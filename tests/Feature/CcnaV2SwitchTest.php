<?php

namespace Tests\Feature;

use App\Console\Commands\CcnaV2Command;
use App\Models\Attempt;
use App\Models\AttemptAnswer;
use App\Models\Certification;
use App\Models\Question;
use App\Models\Setting;
use App\Models\User;
use Carbon\Carbon;
use Database\Seeders\CertificationSeeder;
use Database\Seeders\CertificationTranslationsSeeder;
use Database\Seeders\CourseTranslationsSeeder;
use Database\Seeders\QuestionTranslationsSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * Bascule CCNA v1.1 -> v2.0 (certifloop:ccna-v2) sur le contenu reel du depot :
 * rien avant le 3 fevrier 2027, puis questions reclassees, hors-programme retirees
 * sans etre supprimees, nouvelles questions, cours et poids v2.0, une seule fois.
 */
class CcnaV2SwitchTest extends TestCase
{
    use RefreshDatabase;

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    private function seedContent(): void
    {
        foreach ([CertificationSeeder::class, CertificationTranslationsSeeder::class, CourseTranslationsSeeder::class, QuestionTranslationsSeeder::class] as $seeder) {
            $this->app->make($seeder)->run();
        }
    }

    public function test_switch_waits_for_the_date_then_applies_once(): void
    {
        $this->seedContent();
        $bank = json_decode(file_get_contents(database_path('seeders/data/ccna-v2/bank.json')), true);
        $cert = Certification::where('slug', 'ccna-200-301')->firstOrFail();
        $before = $cert->allQuestions()->count();

        // Une tentative passee qui touche une question bientot retiree.
        $retiredPosition = $bank['retire'][0];
        $retiredQuestion = $cert->allQuestions()->where('position', $retiredPosition)->firstOrFail();
        $user = User::factory()->create();
        $attempt = Attempt::create(['user_id' => $user->id, 'certification_id' => $cert->id, 'total_questions' => 1, 'passing_score' => 1, 'started_at' => now(), 'completed_at' => now(), 'score' => 0]);
        AttemptAnswer::create(['attempt_id' => $attempt->id, 'question_id' => $retiredQuestion->id, 'position' => 1, 'is_correct' => false]);

        // Avant le 3 fevrier 2027 : rien ne bouge.
        Carbon::setTestNow('2027-02-02 23:00:00');
        $this->artisan('certifloop:ccna-v2 --if-due')->assertSuccessful();
        $this->assertNull(Setting::get(CcnaV2Command::MARKER));
        $this->assertArrayHasKey('network-fundamentals', $cert->fresh()->syllabus_blueprint);

        // Le jour J : bascule.
        Carbon::setTestNow('2027-02-03 00:05:00');
        $this->artisan('certifloop:ccna-v2 --if-due')->assertSuccessful();
        $cert = $cert->fresh();

        $this->assertNotNull(Setting::get(CcnaV2Command::MARKER));
        $this->assertSame(['infrastructure-connectivity' => 25, 'switching-access' => 25, 'ip-routing' => 20, 'services-security' => 20, 'ai-operations' => 10], $cert->syllabus_blueprint);
        $this->assertNull($cert->version_retires_at);
        $this->assertSame(count($bank['questions']), $cert->questions()->count());
        $this->assertSame(count($bank['retire']), Question::where('certification_id', $cert->id)->whereNotNull('retired_at')->count());
        // Gardees + nouvelles + retirees = toutes les questions, aucune supprimee.
        $this->assertSame(count($bank['questions']) + count($bank['retire']), $cert->allQuestions()->count());
        $this->assertGreaterThanOrEqual($before, $cert->allQuestions()->count());

        // Tous les domaines actifs sont ceux de la v2.0, chaque question a son sujet officiel.
        $domains = $cert->questions()->pluck('syllabus_domain')->unique()->sort()->values()->all();
        $this->assertSame(['ai-operations', 'infrastructure-connectivity', 'ip-routing', 'services-security', 'switching-access'], $domains);
        $this->assertSame(0, $cert->questions()->whereNull('learning_objective')->count());
        $this->assertSame(0, $cert->questions()->get()->filter(fn ($q) => empty($q->translations['fr']['question_text'] ?? null))->count());

        // L'historique reste lisible : la question retiree existe toujours.
        $this->assertNotNull($attempt->attemptAnswers()->first()->question);
        $this->assertNotNull($retiredQuestion->fresh()->retired_at);

        // Cours v2.0 dans les deux langues.
        $this->assertNotEmpty($cert->course_blocks);
        $this->assertCount(count($cert->course_blocks), $cert->translations['fr']['course_blocks']);

        // Une deuxieme passe ne change rien.
        $stamps = fn () => $cert->fresh()->questions()->get()->mapWithKeys(fn ($q) => [$q->id => (string) $q->updated_at])->all();
        $snapshot = $stamps();
        Carbon::setTestNow('2027-02-04 10:00:00');
        $this->artisan('certifloop:ccna-v2 --if-due')->assertSuccessful();
        $this->assertSame($snapshot, $stamps());
    }
}
