<?php

namespace Database\Seeders;

use App\Models\Answer;
use App\Models\Certification;
use App\Models\Question;
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Storage;

class CertificationSeeder extends Seeder
{
    public function run(): void
    {
        $dataDir = database_path('seeders/data');
        $certsFile = $dataDir . '/certifications.json';
        $questionsFile = $dataDir . '/questions.json';

        if (! File::exists($certsFile) || ! File::exists($questionsFile)) {
            $this->command?->warn('Aucun snapshot database/seeders/data - seeder ignoré.');
            return;
        }

        $certs = json_decode(File::get($certsFile), true) ?: [];
        $questionsBySlug = json_decode(File::get($questionsFile), true) ?: [];

        // Assure que le disque public existe (via `php artisan storage:link` normalement)
        Storage::disk('public')->makeDirectory('logos');

        // En production, une banque deja en place n'est pas remplacee : supprimer
        // les questions effacerait aussi, en cascade, l'historique des utilisateurs
        // (reponses d'examen, statistiques, favoris). Pour forcer le remplacement :
        // SEED_REPLACE_QUESTIONS=1 php artisan db:seed --force
        $protectExisting = app()->environment('production')
            && ! filter_var(env('SEED_REPLACE_QUESTIONS', false), FILTER_VALIDATE_BOOL);
        $kept = [];

        foreach ($certs as $data) {
            // Restaure le logo si un fichier source correspondant existe dans data/logos
            $logoPath = $data['logo_path'] ?? null;
            if ($logoPath) {
                $srcLogo = $dataDir . '/logos/' . basename($logoPath);
                if (File::exists($srcLogo) && ! Storage::disk('public')->exists($logoPath)) {
                    Storage::disk('public')->put($logoPath, File::get($srcLogo));
                }
            }

            $cert = Certification::updateOrCreate(
                ['slug' => $data['slug']],
                [
                    'title' => $data['title'],
                    'logo_path' => $logoPath,
                    'description' => $data['description'] ?? null,
                    'long_description' => $data['long_description'] ?? null,
                    'importance' => $data['importance'] ?? null,
                    'target_roles' => $data['target_roles'] ?? null,
                    'duration_minutes' => $data['duration_minutes'] ?? 60,
                    'passing_score' => $data['passing_score'] ?? 26,
                    'total_questions' => $data['total_questions'] ?? 40,
                    'min_questions' => $data['min_questions'] ?? null,
                    'max_questions' => $data['max_questions'] ?? null,
                    'navigation_mode' => $data['navigation_mode'] ?? 'free',
                    'validity_months' => $data['validity_months'] ?? null,
                    'validity_note' => $data['validity_note'] ?? null,
                    'version_retires_at' => $data['version_retires_at'] ?? null,
                    'questions_updated_at' => $data['questions_updated_at'] ?? null,
                    'course_blocks' => $data['course_blocks'] ?? null,
                    'course_updated_at' => $data['course_updated_at'] ?? null,
                    'syllabus_blueprint' => $data['syllabus_blueprint'] ?? null,
                    'is_active' => $data['is_active'] ?? true,
                    'available_languages' => $data['available_languages'] ?? ['fr'],
                    // Canonical language for the flat columns. Legacy snapshots
                    // predating this field fall back to 'fr' (existing content).
                    'default_language' => $data['default_language'] ?? 'fr',
                ]
            );

            // Réinjecte les questions du snapshot pour cette certif (idempotent)
            $snapshot = $questionsBySlug[$data['slug']] ?? [];
            if (empty($snapshot)) {
                continue;
            }

            if ($protectExisting && $cert->allQuestions()->exists()) {
                $kept[] = $data['slug'];
                continue;
            }

            // Purge puis réinsère - évite d'accumuler des doublons quand on re-seed
            $cert->allQuestions()->delete();
            foreach ($snapshot as $qData) {
                $question = Question::create([
                    'certification_id' => $cert->id,
                    'position' => $qData['position'] ?? 1,
                    'topic' => $qData['topic'] ?? null,
                    'concept_group_key' => $qData['concept_group_key'] ?? null,
                    'syllabus_domain' => $qData['syllabus_domain'] ?? null,
                    'learning_objective' => $qData['learning_objective'] ?? null,
                    'scenario' => $qData['scenario'] ?? null,
                    'question_text' => $qData['question_text'],
                    'explanation' => $qData['explanation'] ?? null,
                    'question_type' => $qData['question_type'] ?? 'multiple_choice',
                    'matching_pairs' => $qData['matching_pairs'] ?? null,
                    'retired_at' => $qData['retired_at'] ?? null,
                ]);
                foreach ($qData['answers'] as $aData) {
                    Answer::create([
                        'question_id' => $question->id,
                        'letter' => $aData['letter'],
                        'answer_text' => $aData['answer_text'],
                        'rationale' => $aData['rationale'] ?? null,
                        'is_correct' => (bool) $aData['is_correct'],
                    ]);
                }
            }
        }

        if ($kept) {
            $this->command?->warn('Questions existantes conservées (production) : ' . implode(', ', $kept)
                . '. Pour les remplacer : SEED_REPLACE_QUESTIONS=1 php artisan db:seed --force');
        }

        $this->command?->info(sprintf(
            'Snapshot restauré : %d certifications, %d questions.',
            count($certs),
            Question::count()
        ));
    }
}
