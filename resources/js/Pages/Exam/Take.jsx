import AppLayout from '@/Layouts/AppLayout';
import Icon from '@/Components/Icons';
import { useT } from '@/lib/i18n';
import { domainLabel } from '@/lib/domains';
import { haptic, playCombo, playCorrect, playFinish, playWrong, setSoundEnabled, soundEnabled } from '@/lib/feedbackFx';
import { Head, router } from '@inertiajs/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { pushToast } from '@/Components/Toaster';
import ScenarioText from '@/Components/ScenarioText';

function formatTime(seconds) {
    if (seconds < 0) seconds = 0;
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export default function Take({ attempt, certification, questions, cert_progress = null }) {
    const t = useT();
    const [current, setCurrent] = useState(0);
    const [answers, setAnswers] = useState({});
    const [submitting, setSubmitting] = useState(false);
    const [answerMode, setAnswerMode] = useState('manual');
    const [pendingLeave, setPendingLeave] = useState(null);
    const [justPicked, setJustPicked] = useState(null);
    const [confirmFinish, setConfirmFinish] = useState(false);
    const submittingRef = useRef(false);
    const allowLeaveRef = useRef(false);

    // Mode de navigation propre a la certif :
    //  'free'              : nav libre, retour possible, grille visible (ITIL-like)
    //  'sequential_locked' : pas de retour, pas de grille, skip autorise (CCNA-like)
    const isLockedNav = certification.navigation_mode === 'sequential_locked';
    // Une fois qu'on est passe a la question N, les questions < N sont
    // definitivement inaccessibles en mode locked. On track la plus haute
    // question atteinte pour empecher les setCurrent regressifs.
    const maxReachedRef = useRef(0);
    useEffect(() => {
        if (current > maxReachedRef.current) maxReachedRef.current = current;
    }, [current]);
    // Wrapper defensif : en mode locked, refuse tout setCurrent < maxReached.
    // Bloque aussi toute navigation une fois le timer expire (frozen).
    const safeSetCurrent = (updater) => {
        if (frozenRef.current) return;
        setCurrent((c) => {
            const next = typeof updater === 'function' ? updater(c) : updater;
            if (isLockedNav && next < maxReachedRef.current) return c;
            return next;
        });
    };

    // Tier de warning affiche dans la modal de sortie :
    //  0 = warning basique (aucun streak en jeu OU practice)
    //  1 = streak >= 1 ET budget quit restant (1er quit "gratuit")
    //  2 = streak >= 1 ET budget quit epuise (2e quit = reset streak)
    const exitTier = (() => {
        if (!cert_progress || cert_progress.perfect_runs === 0) return 0;
        if (cert_progress.quits_left > 0) return 1;
        return 2;
    })();

    const feedbackMode = attempt.feedback_mode || 'deferred';
    const isInstant = feedbackMode === 'instant';

    const totalSeconds = attempt.duration_minutes * 60;
    const startedAt = useMemo(() => new Date(attempt.started_at).getTime(), [attempt.started_at]);
    const [remaining, setRemaining] = useState(() => {
        const elapsed = Math.floor((Date.now() - startedAt) / 1000);
        return Math.max(0, totalSeconds - elapsed);
    });

    // Timer expire : on gele toutes les interactions (clic reponse, nav, raccourcis)
    // avant meme que le POST submit ne parte. Evite le tir groupe "clic + expire".
    const [frozen, setFrozen] = useState(false);
    const frozenRef = useRef(false);
    useEffect(() => { frozenRef.current = frozen; }, [frozen]);

    // Mode locked (CCNA-like) : une reponse n'est "committee" qu'apres Next.
    // Le set des question IDs committees est envoye tel quel au submit ; la
    // selection en cours (non-committee) est perdue si le timer expire.
    const [committedIds, setCommittedIds] = useState(() => new Set());

    // Warning 15 minutes (mode free = ITIL-like). Trigger une fois, non bloquant.
    const [warn15Open, setWarn15Open] = useState(false);
    const warn15FiredRef = useRef(false);

    // Intro cinematic : au chargement de l'examen on plonge la page dans le
    // noir en gardant seulement le compteur qui tourne, puis on fond vers le
    // layout normal. Skippe si l'utilisateur reprend un examen deja commence
    // (elapsed > 3 s = ce n'est pas le vrai debut, ex: reload).
    // phases : 'lock' (plein ecran noir + timer) -> 'reveal' (fade) -> 'done'
    const [introPhase, setIntroPhase] = useState(() => {
        const elapsed = Math.floor((Date.now() - startedAt) / 1000);
        return elapsed > 3 ? 'done' : 'lock';
    });
    useEffect(() => {
        if (introPhase !== 'lock') return;
        const t1 = setTimeout(() => setIntroPhase('reveal'), 500);
        const t2 = setTimeout(() => setIntroPhase('done'), 1200);
        return () => { clearTimeout(t1); clearTimeout(t2); };
    }, [introPhase]);

    useEffect(() => {
        try {
            const m = window.localStorage.getItem('exam.answer_mode');
            if (m === 'auto' || m === 'manual') setAnswerMode(m);
        } catch { /* ignore */ }
    }, []);

    useEffect(() => {
        const timer = setInterval(() => {
            const elapsed = Math.floor((Date.now() - startedAt) / 1000);
            const rem = Math.max(0, totalSeconds - elapsed);
            setRemaining(rem);
            // 15-min warning (mode free uniquement, matches PeopleCert/ITIL)
            // Pas d'alerte pour une session courte (sprint) : elle dure elle-meme ~15 min.
            if (!warn15FiredRef.current && !isLockedNav && totalSeconds > 20 * 60 && rem > 0 && rem <= 15 * 60) {
                warn15FiredRef.current = true;
                setWarn15Open(true);
            }
            if (rem <= 0) {
                clearInterval(timer);
                // Gele l'UI AVANT d'appeler submit : les selections restees non
                // committees en mode locked seront ignorees par l'appel submit(true).
                setFrozen(true);
                frozenRef.current = true;
                submit(true);
            }
        }, 1000);
        return () => clearInterval(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        const handler = (e) => {
            if (frozenRef.current) return;
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
            if (e.key === 'ArrowLeft') safeSetCurrent((c) => Math.max(0, c - 1));
            if (e.key === 'ArrowRight') safeSetCurrent((c) => Math.min(questions.length - 1, c + 1));
            const q = questions[current];
            // Matching questions : keyboard shortcuts disabled (click-based UI)
            if (q && q.question_type !== 'matching' && /^[1-9]$/.test(e.key)) {
                const idx = parseInt(e.key, 10) - 1;
                if (q.answers[idx]) {
                    q.is_multi_select
                        ? toggleMulti(q.id, q.answers[idx].id)
                        : pick(q.id, q.answers[idx].id);
                }
            }
        };
        window.addEventListener('keydown', handler);
        return () => window.removeEventListener('keydown', handler);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [current, questions, answerMode]);

    useEffect(() => {
        const beforeUnload = (e) => {
            if (submittingRef.current || allowLeaveRef.current) return;
            // Best-effort abandon signal for tab close / navigator kill.
            // sendBeacon est le seul appel HTTP autorise durant beforeunload.
            // On envoie un FormData vide - le controller ne lit pas de body.
            try {
                const url = route('exam.abandon', attempt.id);
                const csrf = document.querySelector('meta[name="csrf-token"]')?.getAttribute('content');
                const fd = new FormData();
                if (csrf) fd.append('_token', csrf);
                navigator.sendBeacon?.(url, fd);
            } catch { /* silent - beforeunload doesn't allow throwing */ }
            e.preventDefault();
            e.returnValue = '';
        };
        window.addEventListener('beforeunload', beforeUnload);

        const removeBefore = router.on('before', (event) => {
            if (submittingRef.current || allowLeaveRef.current) return;
            event.preventDefault();
            const visit = event.detail?.visit;
            if (visit) {
                setPendingLeave({
                    url: visit.url?.toString() || visit.href || '/',
                    method: visit.method || 'get',
                });
            }
        });

        // Bouton Back du navigateur : par defaut il quitte l'examen sans
        // declencher le "before" Inertia. On empile un state sentinelle a
        // l'arrivee sur la page et, a chaque popstate, on le re-empile pour
        // rester sur l'URL de l'examen tout en ouvrant le modal de sortie.
        const examUrl = window.location.href;
        window.history.pushState({ examSentinel: true }, '', examUrl);
        const onPopState = () => {
            if (submittingRef.current || allowLeaveRef.current) return;
            // Re-empile pour bloquer le prochain Back tant que le modal n'est
            // pas confirme (sinon la barre d'URL "recule" et l'utilisateur voit
            // deux URL differentes selon qu'il clique Continuer ou Confirmer).
            window.history.pushState({ examSentinel: true }, '', examUrl);
            setPendingLeave({
                url: route('certifications.exam', { certification: certification.slug }),
                method: 'get',
            });
        };
        window.addEventListener('popstate', onPopState);

        return () => {
            window.removeEventListener('beforeunload', beforeUnload);
            window.removeEventListener('popstate', onPopState);
            removeBefore();
        };
    }, []);

    const q = questions[current];
    const totalQuestions = questions.length;

    // "Answered" detection : depends on question type
    //  - single-choice : truthy scalar
    //  - multi-select  : non-empty array
    //  - matching      : object with at least one key mapped
    const isAnswered = (qq, val) => {
        if (val === null || val === undefined) return false;
        if (qq?.question_type === 'matching') return typeof val === 'object' && Object.keys(val).length > 0;
        if (qq?.is_multi_select) return Array.isArray(val) && val.length > 0;
        return !!val;
    };
    const answeredCount = questions.filter((qq) => isAnswered(qq, answers[qq.id])).length;
    const progressPct = (answeredCount / totalQuestions) * 100;

    // Entrainement (correction immediate) : verdict de chaque reponse, serie de
    // bonnes reponses d'affilee et XP gagnes pendant la session. L'examen blanc
    // classique n'affiche rien de tout ca, comme le vrai examen.
    const verdictOf = (qq) => {
        if (!isInstant || !qq || qq.question_type === 'matching') return null;
        const val = answers[qq.id];
        if (!isAnswered(qq, val)) return null;
        const correctIds = qq.answers.filter((a) => a.is_correct === true).map((a) => a.id);
        if (qq.is_multi_select) {
            return val.length === correctIds.length && val.every((id) => correctIds.includes(id));
        }
        return correctIds.includes(val);
    };
    const [log, setLog] = useState([]); // [{ id, ok }] dans l'ordre des reponses
    const [sound, setSound] = useState(true);
    useEffect(() => { setSound(soundEnabled()); }, []);
    const toggleSound = () => {
        setSound((on) => {
            setSoundEnabled(!on);
            return !on;
        });
    };
    const runOf = (entries) => {
        let c = 0;
        for (let i = entries.length - 1; i >= 0 && entries[i].ok; i--) c++;
        return c;
    };
    useEffect(() => {
        if (!isInstant) return;
        const logged = new Set(log.map((l) => l.id));
        const fresh = questions
            .filter((qq) => !logged.has(qq.id))
            .map((qq) => ({ id: qq.id, ok: verdictOf(qq) }))
            .filter((x) => x.ok !== null);
        if (fresh.length === 0) return;
        const next = [...log, ...fresh];
        setLog(next);
        const last = fresh[fresh.length - 1];
        const run = runOf(next);
        if (last.ok) {
            if ([3, 5, 10, 15, 20, 30].includes(run)) playCombo(); else playCorrect();
            haptic(15);
        } else {
            playWrong();
            haptic([30, 50, 30]);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [answers]);
    const combo = runOf(log);
    const bestCombo = log.reduce((acc, l) => {
        const cur = l.ok ? acc.cur + 1 : 0;
        return { cur, best: Math.max(acc.best, cur) };
    }, { cur: 0, best: 0 }).best;
    const sessionXp = log.filter((l) => l.ok).length * 10;
    const currentVerdict = q ? (log.find((l) => l.id === q.id)?.ok ?? null) : null;
    const isSprint = attempt.kind === 'sprint';

    // Nouvelle question : on remonte en haut (sur mobile, on finit souvent en bas).
    useEffect(() => {
        if (typeof window !== 'undefined' && window.scrollY > 0) window.scrollTo({ top: 0 });
    }, [current]);

    // Single-choice pick : single answer_id, with auto-advance if enabled.
    const pick = (questionId, answerId) => {
        if (frozenRef.current) return;
        if (isInstant && answers[questionId]) return;
        setAnswers((a) => ({ ...a, [questionId]: answerId }));
        if (answerMode === 'auto' && !isInstant) {
            setJustPicked(questionId);
            const idx = questions.findIndex((qq) => qq.id === questionId);
            if (idx >= 0 && idx < questions.length - 1) {
                setTimeout(() => {
                    safeSetCurrent((c) => (c === idx ? idx + 1 : c));
                    setJustPicked(null);
                }, 320);
            } else {
                setTimeout(() => setJustPicked(null), 500);
            }
        }
    };

    // Multi-select toggle : add/remove from the array. No auto-advance (user
    // needs to pick multiple items and click Next themselves).
    const toggleMulti = (questionId, answerId) => {
        if (frozenRef.current) return;
        if (isInstant && Array.isArray(answers[questionId]) && answers[questionId].length > 0) return;
        setAnswers((a) => {
            const current = Array.isArray(a[questionId]) ? a[questionId] : [];
            const has = current.includes(answerId);
            const next = has ? current.filter((x) => x !== answerId) : [...current, answerId];
            return { ...a, [questionId]: next };
        });
    };

    // Matching : record left -> right mapping.
    const setMatchingPair = (questionId, leftKey, rightKey) => {
        if (frozenRef.current) return;
        setAnswers((a) => ({
            ...a,
            [questionId]: {
                ...(typeof a[questionId] === 'object' && a[questionId] !== null ? a[questionId] : {}),
                [leftKey]: rightKey,
            },
        }));
    };
    const clearMatchingPair = (questionId, leftKey) => {
        if (frozenRef.current) return;
        setAnswers((a) => {
            const bucket = { ...(typeof a[questionId] === 'object' && a[questionId] !== null ? a[questionId] : {}) };
            delete bucket[leftKey];
            return { ...a, [questionId]: bucket };
        });
    };

    // fromTimer = true : le timer a expire, on n'auto-commit PAS la selection
    // en cours (matches CCNA reality : reponse selectionnee sans Next = perdue).
    // fromTimer = false : soumission manuelle (Finish/last-question Next), on
    // commit la selection courante si elle est repondue.
    const submit = (fromTimer = false) => {
        if (submittingRef.current) return;
        submittingRef.current = true;
        setSubmitting(true);
        if (isInstant) {
            try { window.sessionStorage.setItem(`certifloop.best_combo.${attempt.id}`, String(bestCombo)); } catch { /* ignore */ }
            playFinish();
        }

        let payloadAnswers = answers;
        if (isLockedNav) {
            const committedNow = new Set(committedIds);
            if (!fromTimer) {
                const qq = questions[current];
                if (qq && isAnswered(qq, answers[qq.id])) committedNow.add(qq.id);
            }
            payloadAnswers = Object.fromEntries(
                Object.entries(answers).filter(([qid]) => committedNow.has(Number(qid)))
            );
        }

        router.post(
            route('exam.submit', attempt.id),
            { answers: payloadAnswers },
            {
                // Echec (reseau, session expiree...) : message, et le bouton
                // redevient utilisable au lieu de rester bloque.
                onError: () => pushToast({ variant: 'error', message: t('exam_take.submit_failed') }),
                onFinish: () => {
                    submittingRef.current = false;
                    setSubmitting(false);
                },
            }
        );
    };

    // Bouton Terminer : avec des questions sans reponse, on confirme d'abord
    // (comme au vrai examen) ; le chrono, lui, soumet directement.
    const requestFinish = () => {
        if (frozenRef.current || submittingRef.current) return;
        if (totalQuestions - answeredCount > 0) setConfirmFinish(true);
        else submit(false);
    };

    const confirmLeave = async () => {
        allowLeaveRef.current = true;
        const target = pendingLeave;
        setPendingLeave(null);
        // Marque l'attempt comme abandonne cote serveur avant de naviguer.
        // fetch (avec keepalive) est plus fiable que router.post ici car on
        // veut naviguer immediatement sans attendre le round-trip Inertia.
        try {
            const csrf = document.querySelector('meta[name="csrf-token"]')?.getAttribute('content');
            await fetch(route('exam.abandon', attempt.id), {
                method: 'POST',
                keepalive: true,
                headers: {
                    'Accept': 'application/json',
                    'X-Requested-With': 'XMLHttpRequest',
                    ...(csrf ? { 'X-CSRF-TOKEN': csrf } : {}),
                },
            });
        } catch { /* on navigue meme si l'abandon POST echoue - le sendBeacon prend le relais */ }
        if (target) {
            if ((target.method || 'get').toLowerCase() === 'get') {
                router.visit(target.url);
            } else {
                window.location.href = target.url;
            }
        }
    };

    const cancelLeave = () => setPendingLeave(null);

    const prevQ = () => {
        if (frozenRef.current) return;
        safeSetCurrent((c) => Math.max(0, c - 1));
    };
    const nextQ = () => {
        if (frozenRef.current) return;
        // En mode locked, cliquer Next commit definitivement la selection
        // courante (si repondue). Une question skip (non repondue) reste
        // non-committee = comptera 0 point a la correction.
        if (isLockedNav) {
            const qq = questions[current];
            if (qq && isAnswered(qq, answers[qq.id])) {
                setCommittedIds((s) => {
                    if (s.has(qq.id)) return s;
                    const next = new Set(s);
                    next.add(qq.id);
                    return next;
                });
            }
        }
        safeSetCurrent((c) => Math.min(totalQuestions - 1, c + 1));
    };
    const isLast = current >= totalQuestions - 1;
    const continueQ = () => {
        if (frozenRef.current) return;
        if (isLast) requestFinish(); else nextQ();
    };
    const continueRef = useRef(continueQ);
    continueRef.current = continueQ;
    useEffect(() => {
        if (!isInstant) return undefined;
        const onEnter = (e) => {
            if (e.key !== 'Enter' || e.target.tagName === 'BUTTON') return;
            if (currentVerdict === null) return;
            e.preventDefault();
            continueRef.current();
        };
        window.addEventListener('keydown', onEnter);
        return () => window.removeEventListener('keydown', onEnter);
    }, [currentVerdict]);
    const remainingQuestions = totalQuestions - answeredCount;
    const timeCritical = remaining < 60;

    return (
        <AppLayout full immersive>
            <Head title={t('exam_take.page_title', { title: certification.title })} />

            <div className="glass-nav border-b-0">
                <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-2 sm:px-6 sm:py-3">
                    {/* Mobile : barre minimale, la question et le chrono seulement. */}
                    <div className="font-mono text-sm tabular-nums text-ink-900 sm:hidden dark:text-white">
                        <span className="font-bold">{q.position}</span>
                        <span className="text-ink-400">/{totalQuestions}</span>
                        {isInstant ? (
                            <SessionStats combo={combo} xp={sessionXp} t={t} />
                        ) : (
                            <span className="ml-3 text-xs text-ink-500">{answeredCount} {t('exam_take.locked_nav_answered_short')}</span>
                        )}
                    </div>
                    <div className="hidden items-center gap-3 sm:flex">
                        {certification.logo_path ? (
                            <img src={`/storage/${certification.logo_path}`} alt="" className="h-9 w-9 rounded-md object-contain dark:bg-white dark:p-0.5" />
                        ) : (
                            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-500 text-xs font-bold text-white">
                                {certification.title.slice(0, 2).toUpperCase()}
                            </div>
                        )}
                        <div>
                            <div className="text-xs text-ink-500">
                                {isSprint
                                    ? t('exam_take.sprint_label', { n: totalQuestions })
                                    : attempt.practice_domain
                                        ? t('exam_take.practice_session', { domain: domainLabel(t, attempt.practice_domain) })
                                        : t('exam_take.exam_in_progress')}
                            </div>
                            <div className="text-sm font-semibold text-ink-900 dark:text-white">
                                {certification.title}
                            </div>
                        </div>
                    </div>
                    <div className="flex items-center gap-4">
                        <div className="hidden text-right sm:block">
                            <div className="text-xs text-ink-500">{t('exam_take.answered_label')}</div>
                            <div className="font-mono text-sm font-bold text-ink-900 dark:text-white">
                                {answeredCount}/{totalQuestions}
                            </div>
                        </div>
                        {isInstant && (
                            <span className="hidden sm:inline-flex">
                                <SessionStats combo={combo} xp={sessionXp} t={t} />
                            </span>
                        )}
                        {isInstant && (
                            <button
                                type="button"
                                onClick={toggleSound}
                                className="flex h-9 w-9 items-center justify-center rounded-lg text-ink-500 transition hover:bg-ink-100 hover:text-ink-900 dark:hover:bg-ink-800 dark:hover:text-white"
                                aria-label={sound ? t('exam_take.sound_off') : t('exam_take.sound_on')}
                                aria-pressed={sound}
                                title={sound ? t('exam_take.sound_off') : t('exam_take.sound_on')}
                            >
                                {sound ? <Icon.Volume className="h-4 w-4" /> : <Icon.VolumeOff className="h-4 w-4" />}
                            </button>
                        )}
                        {answerMode === 'auto' && !isInstant && (
                            <span className="hidden items-center gap-1 rounded-full border border-brand-500/30 bg-brand-500/5 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-brand-600 dark:text-brand-300 sm:inline-flex">
                                <Icon.Bolt className="h-3 w-3" />
                                {t('exam_take.badge_auto_next')}
                            </span>
                        )}
                        <div
                            className={`relative rounded-xl border px-3 py-1 font-mono text-base font-bold tabular-nums sm:px-4 sm:py-2 sm:text-lg ${
                                timeCritical
                                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-300 animate-pulse'
                                    : 'border-brand-500/20 bg-brand-500/5 text-brand-600 dark:text-brand-300'
                            } ${introPhase !== 'done' ? 'z-[70]' : ''}`}
                            style={{
                                boxShadow: introPhase === 'lock'
                                    ? '0 0 0 100vmax rgba(3,7,18,0.75), 0 0 44px 8px rgba(122,132,255,0.55)'
                                    : introPhase === 'reveal'
                                        ? '0 0 0 100vmax rgba(3,7,18,0), 0 0 0 0 rgba(122,132,255,0)'
                                        : undefined,
                                transition: 'box-shadow 700ms ease-out, border-color 200ms ease-out, color 200ms ease-out',
                            }}
                        >
                            {formatTime(remaining)}
                        </div>
                    </div>
                </div>
                <div className={`${isInstant ? 'h-1.5' : 'h-0.5'} w-full bg-ink-100 dark:bg-ink-800`}>
                    <div
                        className="h-full bg-brand-500 transition-all duration-500"
                        style={{ width: `${progressPct}%` }}
                    />
                </div>
            </div>

            <div className={`mx-auto max-w-6xl px-4 pt-4 sm:px-6 sm:pt-8 ${isInstant && currentVerdict !== null ? 'pb-40' : 'pb-8'}`}>
                <div className="grid gap-6 lg:grid-cols-[1fr_240px]">
                    <div className="min-w-0 sm:card sm:p-10 animate-fade-up" key={q.id}>
                        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                            <div className="badge-brand hidden sm:inline-flex">
                                {t('exam_take.question_progress', { n: q.position, total: totalQuestions })}
                            </div>
                            {q.topic && (
                                <span className="badge-muted">{q.topic}</span>
                            )}
                        </div>
                        {q.scenario && (
                            <div className="mb-6 rounded-xl border-l-4 border-brand-500 bg-brand-500/5 p-4 text-ink-700 dark:text-ink-200">
                                <div className="mb-1 text-xs font-semibold uppercase tracking-wider text-brand-500">{t('exam_take.context_label')}</div>
                                <ScenarioText text={q.scenario} />
                            </div>
                        )}
                        <h2 className="mb-4 whitespace-pre-line text-xl font-bold leading-snug text-ink-900 dark:text-white sm:text-3xl">
                            {q.question_text}
                        </h2>
                        {q.question_type === 'matching' ? (
                            <p className="mb-6 rounded-xl border-l-4 border-brand-500 bg-brand-500/5 p-3 text-sm text-ink-700 dark:text-ink-200">
                                {t('exam_take.matching_hint')}
                            </p>
                        ) : q.is_multi_select ? (
                            <p className="mb-6 rounded-xl border-l-4 border-amber-500 bg-amber-500/5 p-3 text-sm font-medium text-amber-800 dark:text-amber-200">
                                {t('exam_take.multi_select_hint', { n: q.answers.filter((a) => a.is_correct === true).length || 2 })}
                            </p>
                        ) : null}

                        {q.question_type === 'matching' && q.matching ? (
                            <MatchingBoard
                                question={q}
                                answer={answers[q.id]}
                                onSet={(l, r) => setMatchingPair(q.id, l, r)}
                                onClear={(l) => clearMatchingPair(q.id, l)}
                                isInstant={isInstant}
                                t={t}
                            />
                        ) : (
                        <div className="space-y-3">
                            {q.answers.map((a, idx) => {
                                const pickedArr = Array.isArray(answers[q.id]) ? answers[q.id] : null;
                                const selected = q.is_multi_select
                                    ? (pickedArr?.includes(a.id) ?? false)
                                    : answers[q.id] === a.id;
                                const answeredNow = q.is_multi_select
                                    ? (pickedArr?.length ?? 0) > 0
                                    : !!answers[q.id];
                                const flashing = justPicked === q.id && selected && answerMode === 'auto' && !q.is_multi_select;
                                const revealed = isInstant && answeredNow;
                                const isCorrect = a.is_correct === true;
                                const isSelectedWrong = selected && revealed && !isCorrect;

                                let className = 'group flex w-full items-start gap-4 rounded-2xl border-2 p-4 text-left transition-all ';
                                let letterBg = 'bg-ink-100 text-ink-700 group-hover:bg-brand-500/20 group-hover:text-brand-600 dark:bg-ink-800 dark:text-ink-200';

                                if (revealed) {
                                    if (isCorrect) {
                                        className += 'border-emerald-500 bg-emerald-500/10';
                                        letterBg = 'bg-emerald-500 text-white motion-safe:animate-pop';
                                    } else if (isSelectedWrong) {
                                        className += 'border-rose-500 bg-rose-500/10 motion-safe:animate-nudge';
                                        letterBg = 'bg-rose-500 text-white';
                                    } else {
                                        className += 'border-ink-200 bg-white opacity-60 dark:border-ink-800 dark:bg-ink-900/40';
                                    }
                                } else if (selected) {
                                    className += `border-brand-500 bg-brand-500/10 shadow-glow ${flashing ? 'scale-[0.99]' : ''}`;
                                    letterBg = 'bg-brand-500 text-white shadow-glow';
                                } else {
                                    className += 'border-ink-200 bg-white hover:border-brand-500/40 hover:bg-brand-500/5 dark:border-ink-800 dark:bg-ink-900/40 dark:hover:bg-ink-800/60';
                                }

                                return (
                                    <button
                                        key={a.id}
                                        type="button"
                                        onClick={() => q.is_multi_select ? toggleMulti(q.id, a.id) : pick(q.id, a.id)}
                                        disabled={revealed}
                                        className={`${className} ${revealed ? 'cursor-default' : ''}`}
                                    >
                                        <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl font-bold transition ${letterBg}`}>
                                            {revealed && isCorrect ? (
                                                <Icon.Check className="h-5 w-5" />
                                            ) : revealed && isSelectedWrong ? (
                                                <Icon.Close className="h-5 w-5" />
                                            ) : (
                                                a.letter
                                            )}
                                        </span>
                                        <div className="flex-1">
                                            <div className="pt-2 text-base text-ink-900 dark:text-ink-100 sm:text-lg">
                                                {a.answer_text}
                                            </div>
                                            {revealed && (isCorrect || isSelectedWrong) && a.rationale && (
                                                <div className={`mt-2 rounded-lg border-l-2 py-1.5 pl-3 pr-2 text-sm ${
                                                    isCorrect
                                                        ? 'border-emerald-500 bg-emerald-500/5 text-emerald-800 dark:text-emerald-200'
                                                        : 'border-rose-500 bg-rose-500/5 text-rose-800 dark:text-rose-200'
                                                }`}>
                                                    {a.rationale}
                                                </div>
                                            )}
                                        </div>
                                        <span className="hidden shrink-0 self-center rounded border border-ink-200 px-1.5 py-0.5 text-[10px] font-mono text-ink-400 dark:border-ink-800 sm:inline">
                                            {idx + 1}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                        )}

                        {isInstant && isAnswered(q, answers[q.id]) && q.explanation && (
                            <div className="mt-6 rounded-2xl border border-brand-500/30 bg-brand-500/5 p-4">
                                <div className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-brand-600 dark:text-brand-300">
                                    <Icon.Sparkles className="h-3.5 w-3.5" />
                                    {t('exam_take.explanation_label')}
                                </div>
                                <div className="text-sm leading-relaxed text-ink-700 dark:text-ink-200">
                                    {q.explanation}
                                </div>
                            </div>
                        )}

                        <div className="mt-8 flex items-center justify-between">
                            {isLockedNav ? (
                                <span className="font-mono text-[10px] uppercase tracking-widest text-ink-400">
                                    {t('exam_take.locked_nav_hint')}
                                </span>
                            ) : (
                                <button
                                    onClick={prevQ}
                                    disabled={current === 0 || frozen}
                                    className="btn-secondary"
                                >
                                    <Icon.ArrowLeft className="h-4 w-4" />
                                    {t('exam_take.prev')}
                                </button>
                            )}
                            {current < totalQuestions - 1 ? (
                                <button onClick={nextQ} disabled={frozen} className="btn-primary">
                                    {t('exam_take.next')}
                                    <Icon.ArrowRight className="h-4 w-4" />
                                </button>
                            ) : (
                                <button onClick={requestFinish} disabled={submitting || frozen} className="btn-primary bg-emerald-500">
                                    {submitting ? t('exam_take.submitting') : t('exam_take.finish_exam')}
                                    <Icon.Check className="h-4 w-4" />
                                </button>
                            )}
                        </div>
                    </div>

                    <div className="space-y-3 lg:sticky lg:top-24 lg:self-start">
                        {isLockedNav ? (
                            <div className="hidden sm:card sm:block sm:p-4">
                                <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-500">
                                    {t('exam_take.locked_nav_label')}
                                </div>
                                <div className="mb-3 flex items-baseline justify-between font-mono">
                                    <span className="text-3xl font-bold text-ink-900 dark:text-white tabular-nums">
                                        {current + 1}
                                        <span className="text-lg text-ink-400"> / {totalQuestions}</span>
                                    </span>
                                    <span className="text-xs text-ink-500">{answeredCount} {t('exam_take.locked_nav_answered_short')}</span>
                                </div>
                                <p className="text-xs leading-relaxed text-ink-500 dark:text-ink-400">
                                    {t('exam_take.locked_nav_help')}
                                </p>
                            </div>
                        ) : (
                            <div className="sm:card sm:p-4">
                                <div className="mb-3 flex items-center justify-between">
                                    <div className="text-xs font-semibold uppercase tracking-wider text-ink-500">
                                        {t('exam_take.nav_label')}
                                    </div>
                                    <div className="text-xs font-mono text-ink-500">
                                        {answeredCount}/{totalQuestions}
                                    </div>
                                </div>
                                <div className="grid grid-cols-5 gap-1.5 lg:grid-cols-4">
                                    {questions.map((qq, idx) => {
                                        const answered = !!answers[qq.id];
                                        const isCurrent = idx === current;
                                        const v = isInstant ? log.find((l) => l.id === qq.id)?.ok : undefined;
                                        return (
                                            <button
                                                key={qq.id}
                                                onClick={() => safeSetCurrent(idx)}
                                                title={t('exam_take.nav_question_title', { n: qq.position })}
                                                className={`aspect-square rounded-lg text-xs font-mono font-semibold transition ${
                                                    isCurrent
                                                        ? 'bg-brand-500 text-white shadow-glow ring-2 ring-brand-500/50'
                                                        : v === false
                                                        ? 'bg-rose-500/15 text-rose-600 hover:bg-rose-500/25 dark:text-rose-300'
                                                        : answered
                                                        ? 'bg-emerald-500/15 text-emerald-600 hover:bg-emerald-500/25 dark:text-emerald-300'
                                                        : 'bg-ink-100 text-ink-500 hover:bg-ink-200 dark:bg-ink-800 dark:text-ink-400 dark:hover:bg-ink-700'
                                                }`}
                                            >
                                                {qq.position}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                        <button
                            onClick={requestFinish}
                            disabled={submitting || frozen}
                            className="btn-primary w-full bg-emerald-500 !py-3"
                        >
                            {submitting ? t('exam_take.submitting') : t('exam_take.finish')}
                        </button>
                        {!isLockedNav && (
                            <div className="hidden rounded-xl border border-ink-200 bg-white/50 p-3 text-xs lg:block text-ink-500 dark:border-ink-800 dark:bg-ink-900/30">
                                <div className="mb-1 font-semibold text-ink-700 dark:text-ink-300">{t('exam_take.shortcuts_title')}</div>
                                <div>{t('exam_take.shortcut_arrows')}</div>
                                <div>{t('exam_take.shortcut_numbers')}</div>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* Portail vers body : l'animation d'entree du <main> (transform) ferait
                sinon de « fixed » une position relative au main. */}
            {isInstant && currentVerdict !== null && typeof document !== 'undefined' && createPortal(
                <FeedbackBar
                    ok={currentVerdict}
                    combo={combo}
                    letters={q.answers.filter((a) => a.is_correct === true).map((a) => a.letter).join(', ')}
                    remaining={remainingQuestions}
                    isLast={isLast}
                    submitting={submitting}
                    onContinue={continueQ}
                    t={t}
                />,
                document.body,
            )}

            {confirmFinish && typeof document !== 'undefined' && createPortal(
                <div
                    className="fixed inset-0 z-[100] flex items-center justify-center bg-ink-950/70 p-4 backdrop-blur-sm animate-fade-in"
                    onClick={() => setConfirmFinish(false)}
                >
                    <div className="card w-full max-w-md animate-scale-in p-4 sm:p-6" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
                        <h3 className="text-lg font-bold text-ink-900 dark:text-white">{t('exam_take.finish_confirm_title')}</h3>
                        <p className="mt-2 text-sm text-ink-600 dark:text-ink-300">
                            {t('exam_take.finish_confirm_body', { n: totalQuestions - answeredCount })}
                        </p>
                        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                            <button type="button" className="btn-secondary justify-center" onClick={() => setConfirmFinish(false)}>
                                {t('exam_take.finish_confirm_back')}
                            </button>
                            <button
                                type="button"
                                className="btn-primary justify-center bg-emerald-500"
                                disabled={submitting}
                                onClick={() => { setConfirmFinish(false); submit(false); }}
                            >
                                {t('exam_take.finish_confirm_yes')}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body,
            )}

            {pendingLeave && typeof document !== 'undefined' && createPortal(
                <div
                    className="fixed inset-0 z-[100] flex items-center justify-center bg-ink-950/70 p-4 backdrop-blur-sm animate-fade-in"
                    onClick={cancelLeave}
                >
                    <div
                        className="card w-full max-w-md animate-scale-in p-4 sm:p-6"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="mb-4 flex items-center gap-3">
                            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-rose-500/15 text-rose-500">
                                <Icon.Close className="h-5 w-5" />
                            </div>
                            <div>
                                <h3 className="text-lg font-bold text-ink-900 dark:text-white">
                                    {t('exam_take.exit_title')}
                                </h3>
                                <p className="text-xs text-ink-500">{t('exam_take.exit_subtitle')}</p>
                            </div>
                        </div>
                        {exitTier === 1 && cert_progress && (
                            <div className="mb-4 rounded-xl border-l-4 border-amber-500 bg-amber-500/10 p-4 text-sm">
                                <div className="mb-1 flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-widest text-amber-700 dark:text-amber-300">
                                    <Icon.Bolt className="h-3.5 w-3.5" />
                                    {t('exam_take.exit_cert_tier1_kicker')}
                                </div>
                                <p className="text-ink-800 dark:text-ink-100">
                                    {t('exam_take.exit_cert_tier1_body', {
                                        perfect: cert_progress.perfect_runs,
                                        budget: cert_progress.quit_budget,
                                    })}
                                </p>
                            </div>
                        )}
                        {exitTier === 2 && cert_progress && (
                            <div className="mb-4 rounded-xl border-2 border-rose-500 bg-rose-500/15 p-4 text-sm shadow-glow">
                                <div className="mb-1 flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-widest text-rose-700 dark:text-rose-300">
                                    <Icon.Bolt className="h-3.5 w-3.5" />
                                    {t('exam_take.exit_cert_tier2_kicker')}
                                </div>
                                <p className="font-medium text-ink-900 dark:text-white">
                                    {t('exam_take.exit_cert_tier2_body', {
                                        perfect: cert_progress.perfect_runs,
                                        required: cert_progress.required,
                                    })}
                                </p>
                            </div>
                        )}

                        <ul className="space-y-2 rounded-xl border border-rose-500/20 bg-rose-500/5 p-4 text-sm text-ink-800 dark:text-ink-200">
                            <li className="flex items-start gap-2">
                                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500" />
                                <span>
                                    {t('exam_take.exit_reason_progress', { n: answeredCount }).split(':strong').map((chunk, i, arr) => (
                                        <span key={i}>
                                            {chunk}
                                            {i < arr.length - 1 && <strong>{t('exam_take.exit_reason_progress_strong')}</strong>}
                                        </span>
                                    ))}
                                </span>
                            </li>
                            <li className="flex items-start gap-2">
                                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500" />
                                <span>
                                    {t('exam_take.exit_reason_next')
                                        .replace(':strong_questions', ` q `)
                                        .replace(':strong_order', ` o `)
                                        .split(' ')
                                        .map((chunk, i) => {
                                            if (chunk === 'q') return <strong key={i}>{t('exam_take.exit_reason_next_strong_questions')}</strong>;
                                            if (chunk === 'o') return <strong key={i}>{t('exam_take.exit_reason_next_strong_order')}</strong>;
                                            return <span key={i}>{chunk}</span>;
                                        })}
                                </span>
                            </li>
                            <li className="flex items-start gap-2">
                                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500" />
                                <span>
                                    {t('exam_take.exit_reason_abandoned').split(':strong').map((chunk, i, arr) => (
                                        <span key={i}>
                                            {chunk}
                                            {i < arr.length - 1 && <strong>{t('exam_take.exit_reason_abandoned_strong')}</strong>}
                                        </span>
                                    ))}
                                </span>
                            </li>
                        </ul>
                        <div className="mt-5 flex justify-end gap-2">
                            <button onClick={cancelLeave} className="btn-primary">
                                <Icon.Check className="h-4 w-4" />
                                {t('exam_take.exit_continue')}
                            </button>
                            <button
                                onClick={confirmLeave}
                                className="btn border border-rose-500/30 bg-rose-500/10 text-rose-600 hover:bg-rose-500/20 dark:text-rose-300"
                            >
                                {t('exam_take.exit_quit')}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* Warning 15 minutes restantes (ITIL-like, mode free) */}
            {warn15Open && typeof document !== 'undefined' && createPortal(
                <div
                    className="fixed inset-0 z-[110] flex items-center justify-center bg-ink-950/70 p-4 backdrop-blur-sm animate-fade-in"
                    onClick={() => setWarn15Open(false)}
                >
                    <div className="card w-full max-w-md animate-scale-in p-4 sm:p-6" onClick={(e) => e.stopPropagation()}>
                        <div className="mb-4 flex items-center gap-3">
                            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-amber-500/15 text-amber-500">
                                <Icon.Bolt className="h-5 w-5" />
                            </div>
                            <h3 className="text-lg font-bold text-ink-900 dark:text-white">
                                {t('exam_take.warn15_title')}
                            </h3>
                        </div>
                        <p className="mb-5 text-sm text-ink-600 dark:text-ink-300">
                            {t('exam_take.warn15_body')}
                        </p>
                        <button
                            type="button"
                            onClick={() => setWarn15Open(false)}
                            className="btn-primary w-full"
                        >
                            {t('exam_take.warn15_ok')}
                        </button>
                    </div>
                </div>,
                document.body
            )}

            {/* Overlay "temps ecoule" - gele l'UI pendant le POST auto-submit */}
            {frozen && typeof document !== 'undefined' && createPortal(
                <div className="fixed inset-0 z-[120] flex items-center justify-center bg-ink-950/80 p-4 backdrop-blur-sm animate-fade-in">
                    <div className="card w-full max-w-md p-4 sm:p-6 text-center">
                        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-rose-500/15 text-rose-500">
                            <Icon.Close className="h-6 w-6" />
                        </div>
                        <h3 className="mb-2 text-lg font-bold text-ink-900 dark:text-white">
                            {t('exam_take.time_up_title')}
                        </h3>
                        <p className="text-sm text-ink-600 dark:text-ink-300">
                            {isLockedNav ? t('exam_take.time_up_body_locked') : t('exam_take.time_up_body_free')}
                        </p>
                    </div>
                </div>,
                document.body
            )}
        </AppLayout>
    );
}

/**
 * MatchingBoard : click-based pair-matching UI.
 * Left column shows the fixed left items. Right column shows the shuffled right
 * items. Click a left item to select, then click a right item to pair. Click a
 * left item that already has a pair to clear it. Two-column layout keeps it
 * simple and reliable across mobile/desktop (no drag lib required).
 */
// Serie en cours et XP de la session (mode entrainement).
function SessionStats({ combo, xp, t }) {
    return (
        <span className="ml-3 inline-flex items-center gap-2 font-mono text-xs">
            {combo >= 2 && (
                <span
                    key={`c${combo}`}
                    className="inline-flex items-center gap-1 rounded-full bg-orange-500/15 px-2 py-0.5 font-bold text-orange-600 motion-safe:animate-pop dark:text-orange-300"
                    title={t('exam_take.combo_title', { n: combo })}
                >
                    <Icon.Flame className="h-3.5 w-3.5" />
                    {combo}
                </span>
            )}
            {xp > 0 && (
                <span key={`x${xp}`} className="font-semibold text-brand-600 motion-safe:animate-pop dark:text-brand-300">
                    +{xp} XP
                </span>
            )}
        </span>
    );
}

// Barre de correction en bas d'ecran (mode entrainement) : verdict, serie,
// et un seul bouton pour enchainer, sans avoir a defiler.
function FeedbackBar({ ok, combo, letters, remaining, isLast, submitting, onContinue, t }) {
    const milestone = ok && [3, 5, 10, 15, 20, 30].includes(combo);
    let detail;
    if (!ok) detail = t('exam_take.fb_answer_is', { letters });
    else if (milestone) detail = t('exam_take.fb_milestone', { n: combo });
    else if (combo >= 2) detail = t('exam_take.fb_combo', { n: combo });
    else detail = t('exam_take.fb_xp');
    const left = !isLast && remaining > 0 && remaining <= 3 ? t('exam_take.fb_left', { n: remaining }) : null;

    return (
        <div
            className={`fixed inset-x-0 bottom-0 z-40 border-t-2 motion-safe:animate-slide-up ${
                ok
                    ? 'border-emerald-500 bg-emerald-50 dark:bg-[#0b2219]'
                    : 'border-rose-500 bg-rose-50 dark:bg-[#2a0f16]'
            }`}
            role="status"
            aria-live="polite"
        >
            <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 pt-4 sm:px-6" style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}>
                <div className="flex min-w-0 items-center gap-3">
                    <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white motion-safe:animate-pop ${ok ? 'bg-emerald-500' : 'bg-rose-500'}`}>
                        {ok ? <Icon.Check className="h-6 w-6" /> : <Icon.Close className="h-6 w-6" />}
                    </span>
                    <div className="min-w-0">
                        <div className={`text-lg font-bold leading-tight ${ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'}`}>
                            {ok ? t('exam_take.fb_correct') : t('exam_take.fb_wrong')}
                        </div>
                        <div className="line-clamp-2 text-sm text-ink-700 dark:text-ink-200">
                            {milestone && <Icon.Flame className="mr-1 inline h-4 w-4 align-[-3px] text-orange-500" />}
                            {detail}
                            {left && <span className="text-ink-500"> · {left}</span>}
                        </div>
                    </div>
                </div>
                <button
                    type="button"
                    onClick={onContinue}
                    disabled={submitting}
                    autoFocus
                    className={`btn shrink-0 !px-6 !py-3 text-base text-white ${ok ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-600 hover:bg-rose-700'}`}
                >
                    {isLast ? t('exam_take.finish') : t('exam_take.fb_continue')}
                    <Icon.ArrowRight className="h-4 w-4" />
                </button>
            </div>
        </div>
    );
}

function MatchingBoard({ question, answer, onSet, onClear, isInstant, t }) {
    const lefts = question.matching?.lefts ?? [];
    const rights = question.matching?.rights ?? [];
    const picks = typeof answer === 'object' && answer !== null ? answer : {};
    const [selectedLeft, setSelectedLeft] = useState(null);

    // Locked once we're in instant-feedback mode and the answer is committed
    const locked = isInstant && Object.keys(picks).length >= lefts.length;

    // right -> array of leftKeys that map to it (usually 1, but flexibly display all)
    const rightToLefts = Object.entries(picks).reduce((acc, [l, r]) => {
        if (!r) return acc;
        acc[r] = [...(acc[r] || []), l];
        return acc;
    }, {});

    const onLeftClick = (l) => {
        if (locked) return;
        if (picks[l]) {
            onClear(l);
            setSelectedLeft(null);
            return;
        }
        setSelectedLeft(selectedLeft === l ? null : l);
    };
    const onRightClick = (r) => {
        if (locked) return;
        if (!selectedLeft) return;
        onSet(selectedLeft, r);
        setSelectedLeft(null);
    };

    return (
        <div className="grid gap-6 sm:grid-cols-2">
            <div>
                <div className="mb-2 font-mono text-[10px] uppercase tracking-widest text-ink-500">
                    {t('exam_take.matching_left')}
                </div>
                <ul className="space-y-2">
                    {lefts.map((l) => {
                        const paired = picks[l];
                        const isSelected = selectedLeft === l;
                        return (
                            <li key={l}>
                                <button
                                    type="button"
                                    onClick={() => onLeftClick(l)}
                                    disabled={locked}
                                    className={`w-full rounded-xl border-2 p-3 text-left text-sm transition ${
                                        paired
                                            ? 'border-emerald-500 bg-emerald-500/10'
                                            : isSelected
                                                ? 'border-brand-500 bg-brand-500/10 shadow-glow'
                                                : 'border-ink-200 bg-white hover:border-brand-500/40 dark:border-ink-800 dark:bg-ink-900/40'
                                    }`}
                                >
                                    <div className="font-medium text-ink-900 dark:text-white">{l}</div>
                                    {paired && (
                                        <div className="mt-1 flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-300">
                                            <Icon.ArrowRight className="h-3 w-3" />
                                            <span>{paired}</span>
                                            <span className="ml-auto text-[10px] opacity-70">{t('exam_take.matching_click_to_clear')}</span>
                                        </div>
                                    )}
                                </button>
                            </li>
                        );
                    })}
                </ul>
            </div>
            <div>
                <div className="mb-2 font-mono text-[10px] uppercase tracking-widest text-ink-500">
                    {t('exam_take.matching_right')}
                </div>
                <ul className="space-y-2">
                    {rights.map((r) => {
                        const usedBy = rightToLefts[r] ?? [];
                        const available = usedBy.length === 0;
                        return (
                            <li key={r}>
                                <button
                                    type="button"
                                    onClick={() => onRightClick(r)}
                                    disabled={locked || !selectedLeft}
                                    className={`w-full rounded-xl border-2 p-3 text-left text-sm transition ${
                                        !available
                                            ? 'border-emerald-500/60 bg-emerald-500/5 opacity-70'
                                            : selectedLeft
                                                ? 'border-brand-500/40 bg-brand-500/5 hover:bg-brand-500/10'
                                                : 'border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900/40'
                                    } ${!selectedLeft && available ? 'cursor-not-allowed opacity-50' : ''}`}
                                >
                                    <div className="font-medium text-ink-900 dark:text-white">{r}</div>
                                    {!available && (
                                        <div className="mt-1 text-xs text-emerald-700 dark:text-emerald-300">
                                            ← {usedBy.join(', ')}
                                        </div>
                                    )}
                                </button>
                            </li>
                        );
                    })}
                </ul>
            </div>
        </div>
    );
}
