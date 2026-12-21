<?php

use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Schedule;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

// Rappel quotidien pour les streaks a risque : 19h (heure locale du serveur)
Schedule::command('streaks:remind')->dailyAt('19:00');

// Rappel plan de revision si skip 2 jours : quotidien 19h15
Schedule::command('study-plan:remind')->dailyAt('19:15');

// Digest hebdomadaire des plans : lundi matin 8h
Schedule::command('study-plan:digest')->weeklyOn(1, '08:00');

// Comptes sans visite depuis 60 jours : prevenance a J-7, puis suppression. Chaque nuit a 3h.
Schedule::command('accounts:purge-inactive')->dailyAt('03:00');

// CCNA : bascule automatique sur le programme v2.0 des le 3 fevrier 2027 (premier
// jour d'examen v2.0 chez Cisco). Ne fait rien avant la date ni une fois la bascule faite.
Schedule::command('certifloop:ccna-v2 --if-due')->hourly()->withoutOverlapping();
