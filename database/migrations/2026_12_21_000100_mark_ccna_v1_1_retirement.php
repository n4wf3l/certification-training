<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

// CCNA 200-301 v1.1 : dernier jour d'examen le 2 fevrier 2027 (annonce Cisco).
// La fiche affiche alors « Version retiree le ... ». La bascule v2.0 le 3 fevrier
// (certifloop:ccna-v2) remet ce champ a vide.
return new class extends Migration
{
    public function up(): void
    {
        DB::table('certifications')
            ->where('slug', 'ccna-200-301')
            ->whereNull('version_retires_at')
            ->update(['version_retires_at' => '2027-02-02']);
    }

    public function down(): void
    {
        DB::table('certifications')
            ->where('slug', 'ccna-200-301')
            ->where('version_retires_at', '2027-02-02')
            ->update(['version_retires_at' => null]);
    }
};
