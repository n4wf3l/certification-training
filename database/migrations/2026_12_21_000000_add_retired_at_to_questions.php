<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Question retiree : hors du programme en vigueur (ex. CCNA v1.1 -> v2.0).
// Elle sort des tirages, des cartes et des compteurs, mais reste en base pour
// que les resultats d'examens deja passes restent lisibles.
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('questions', function (Blueprint $table) {
            $table->timestamp('retired_at')->nullable()->after('matching_pairs');
            $table->index(['certification_id', 'retired_at']);
        });
    }

    public function down(): void
    {
        Schema::table('questions', function (Blueprint $table) {
            $table->dropIndex(['certification_id', 'retired_at']);
            $table->dropColumn('retired_at');
        });
    }
};
