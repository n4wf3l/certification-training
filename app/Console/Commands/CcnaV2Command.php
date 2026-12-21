<?php

namespace App\Console\Commands;

use App\Models\Answer;
use App\Models\Certification;
use App\Models\Question;
use App\Models\Setting;
use Carbon\CarbonImmutable;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\File;

/**
 * Bascule du CCNA 200-301 de la v1.1 vers la v2.0 (premier jour d'examen v2.0 :
 * 3 fevrier 2027, annonce officielle Cisco).
 *
 * Donnees preparees dans database/seeders/data/ccna-v2/ :
 *  - bank.json          : banque v2.0 complete (questions gardees et nouvelles,
 *                         contenu anglais + traduction francaise), positions a retirer ;
 *  - course.json        : cours restructure sur les 5 domaines v2.0 (en + fr) ;
 *  - certification.json : poids des domaines et textes de la fiche.
 *
 * Mise a jour sur place : une question gardee conserve son identifiant (l'historique
 * des utilisateurs reste attache), une question hors programme est retiree (retired_at)
 * sans etre supprimee. Idempotent : un deuxieme passage ne change rien.
 *
 * Planifie chaque nuit avec --if-due (routes/console.php) : ne fait rien avant la date.
 */
class CcnaV2Command extends Command
{
    public const SLUG = 'ccna-200-301';
    public const GO_LIVE = '2027-02-03';
    public const MARKER = 'ccna_v2_applied_at';

    protected $signature = 'certifloop:ccna-v2
        {--if-due : Ne rien faire avant le 3 fevrier 2027 ni si la bascule est deja faite}
        {--dry-run : Afficher ce qui changerait sans rien ecrire}
        {--force : Rejouer meme si la bascule est deja marquee comme faite}';

    protected $description = 'Bascule le CCNA 200-301 sur le programme v2.0 (questions, domaines, cours).';

    public function handle(): int
    {
        $applied = Setting::get(self::MARKER);
        if ($this->option('if-due')) {
            if ($applied) return self::SUCCESS;
            if (CarbonImmutable::now('UTC')->lt(CarbonImmutable::parse(self::GO_LIVE, 'UTC'))) return self::SUCCESS;
        } elseif ($applied && ! $this->option('force') && ! $this->option('dry-run')) {
            $this->info("Bascule deja faite le {$applied}. Utiliser --force pour rejouer.");
            return self::SUCCESS;
        }

        $dir = database_path('seeders/data/ccna-v2');
        foreach (['bank.json', 'course.json', 'certification.json'] as $file) {
            if (! File::exists("$dir/$file")) {
                $this->error("Fichier manquant : $dir/$file");
                return self::FAILURE;
            }
        }
        $bank = json_decode(File::get("$dir/bank.json"), true);
        $course = json_decode(File::get("$dir/course.json"), true);
        $meta = json_decode(File::get("$dir/certification.json"), true);

        $cert = Certification::where('slug', self::SLUG)->first();
        if (! $cert) {
            $this->error('Certification '.self::SLUG.' introuvable.');
            return self::FAILURE;
        }

        $existing = $cert->allQuestions()->with('answers')->get()->keyBy('position');
        $stats = ['updated' => 0, 'created' => 0, 'retired' => 0];
        foreach ($bank['questions'] as $item) {
            $stats[$existing->has($item['position']) ? 'updated' : 'created']++;
        }
        $retire = array_values(array_filter($bank['retire'], fn ($p) => $existing->has($p)));
        $stats['retired'] = count($retire);

        $this->line(sprintf(
            'CCNA v2.0 : %d questions mises a jour, %d ajoutees, %d retirees ; cours %d blocs.',
            $stats['updated'], $stats['created'], $stats['retired'], count($course['en'])
        ));
        if ($this->option('dry-run')) return self::SUCCESS;

        DB::transaction(function () use ($cert, $bank, $course, $meta, $existing, $retire) {
            $now = now();
            foreach ($bank['questions'] as $item) {
                $question = $existing->get($item['position']) ?? new Question(['certification_id' => $cert->id, 'position' => $item['position']]);
                $question->fill([
                    'topic' => $item['topic'],
                    'scenario' => $item['scenario'],
                    'question_text' => $item['question_text'],
                    'explanation' => $item['explanation'],
                    'syllabus_domain' => $item['syllabus_domain'],
                    'learning_objective' => $item['learning_objective'],
                    'question_type' => $item['question_type'] ?? 'multiple_choice',
                    'matching_pairs' => $item['matching_pairs'] ?? null,
                    'translations' => $item['translations'] ?? null,
                    'retired_at' => null,
                ]);
                $question->certification_id = $cert->id;
                $question->save();

                $letters = [];
                foreach ($item['answers'] ?? [] as $a) {
                    $letters[] = $a['letter'];
                    $answer = $question->answers->firstWhere('letter', $a['letter'])
                        ?? new Answer(['question_id' => $question->id, 'letter' => $a['letter']]);
                    $answer->fill([
                        'answer_text' => $a['answer_text'],
                        'rationale' => $a['rationale'] ?? null,
                        'is_correct' => (bool) $a['is_correct'],
                        'translations' => $a['translations'] ?? null,
                    ]);
                    $answer->question_id = $question->id;
                    $answer->save();
                }
                // Lettres disparues : uniquement sur une question qui n'a jamais servi.
                if ($question->answers->isNotEmpty()) {
                    foreach ($question->answers->whereNotIn('letter', $letters) as $old) {
                        $old->delete();
                    }
                }
            }

            Question::where('certification_id', $cert->id)
                ->whereIn('position', $retire)
                ->whereNull('retired_at')
                ->update(['retired_at' => $now]);

            $translations = $cert->translations ?? [];
            $translations['fr'] = array_merge($translations['fr'] ?? [], $meta['translations']['fr'] ?? [], ['course_blocks' => $course['fr']]);
            $cert->fill([
                'title' => $meta['title'] ?? $cert->title,
                'description' => $meta['description'] ?? $cert->description,
                'long_description' => $meta['long_description'] ?? $cert->long_description,
                'validity_note' => $meta['validity_note'] ?? $cert->validity_note,
                'syllabus_blueprint' => $meta['syllabus_blueprint'],
                'version_retires_at' => null,
                'course_blocks' => $course['en'],
                'course_updated_at' => $now,
                'questions_updated_at' => $now,
            ]);
            $cert->translations = $translations;
            $cert->save();

            Setting::set(self::MARKER, $now->toIso8601String());
        });

        $this->info('Bascule CCNA v2.0 faite.');
        return self::SUCCESS;
    }
}
