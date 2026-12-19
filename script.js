// script.js - ITItest Bilingual Online MCQ Engine (मराठी & English) with Trainee Profile, Proctoring & 45-Min Timer

// State
let allModules = {};
let modulesMeta = {};
let currentTrade = 'copa'; // 'copa' | 'es'
let currentTestMode = 'part'; // 'part' | 'chapter' | 'group'
let currentTestModeSnapshot = 'part';
let selectedGroupModules = new Set();
let currentGroupModules = [];
let tradeDataCache = {}; // { es: { modules, meta }, copa: { modules, meta } }
let currentModuleKey = null;
let currentPartIndex = 0;
let currentQuestions = [];
let userAnswers = {}; // map index -> selectedOptionIndex (0, 1, 2, 3)
let currentQuestionIndex = 0;
let timerInterval;
let displayLanguage = 'both'; // 'both', 'mr', 'en'
let currentView = 'modules'; // 'modules', 'test', 'result'
let lastCompletedReview = null;

const TRADE_CONFIGS = {
    es: {
        id: 'es',
        labelEn: 'Employability Skills (1st Year CTS)',
        labelMr: 'रोजगार कौशल्ये (Employability Skills)',
        subtitleMr: 'रोजगार कौशल्ये प्रश्नसंच (Employability Skills) — निमी व डीजीटी अभ्यासक्रमानुसार',
        questionsFile: 'questions.json',
        metaFile: 'modules_meta.json'
    },
    copa: {
        id: 'copa',
        labelEn: 'COPA Trade (Master Question Bank)',
        labelMr: 'कोपा ट्रेड (COPA Trade)',
        subtitleMr: 'कोपा ट्रेड प्रश्नसंच (COPA Trade) — निमी व डीजीटी अभ्यासक्रमानुसार',
        questionsFile: 'copa_questions.json',
        metaFile: 'copa_modules_meta.json'
    }
};

// Exam Security & Attempt Tracking State
let violationCount = 0;
let violationLog = [];
let proctoringArmed = false;
let proctorArmTimer = null;
let isTestTransitioning = false;
let isWarningModalOpen = false;
let isConfirmModalOpen = false;
let lastViolationAt = 0;
let fullscreenWasActive = false;
let lastAutoSubmitReason = null; // null | 'timeout' | 'violations'
let examToastTimer = null;

// Trainee Profile State
let currentTrainee = {
    name: '',
    trade: '',
    iti: ''
};
let pendingTestConfig = null;

const APP_VERSION = '1.1.7';
const PWA_INSTALLED_KEY = 'pwa_installed';
const PWA_INSTALLED_VERSION_KEY = 'pwa_installed_version';
const QUESTIONS_PER_TEST = 25;
const PASSING_PERCENTAGE = 40;
const TEST_DURATION_MINUTES = 45;
const TEST_DURATION_SECONDS = TEST_DURATION_MINUTES * 60; // 2700 seconds
const MAX_VIOLATIONS = 3;
const INSTRUCTOR_RESET_PIN = '2026';
const ATTEMPTS_STORAGE_KEY = 'onlinemcq_attempts_v1';
const HISTORY_STORAGE_KEY = 'onlinemcq_results_history_v1';

// DOM Elements
const moduleGrid = document.getElementById('module-grid');
const mainContainer = document.querySelector('main');

function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

async function loadTradeData(tradeKey) {
    const cfg = TRADE_CONFIGS[tradeKey] || TRADE_CONFIGS.copa;
    if (tradeDataCache[cfg.id]) {
        return tradeDataCache[cfg.id];
    }

    const resQuestions = await fetch(cfg.questionsFile);
    if (!resQuestions.ok) {
        throw new Error(`${cfg.questionsFile} लोड करण्यास अयशस्वी (Failed to load ${cfg.questionsFile})`);
    }
    const modules = await resQuestions.json();

    let meta = {};
    try {
        const resMeta = await fetch(cfg.metaFile);
        if (resMeta.ok) {
            meta = await resMeta.json();
        }
    } catch (e) {
        console.log(`Using inline module headers for ${cfg.id}`);
    }

    tradeDataCache[cfg.id] = { modules, meta };
    return tradeDataCache[cfg.id];
}

// Initialization
document.addEventListener('DOMContentLoaded', async () => {
    try {
        document.querySelectorAll('.trade-pill[data-trade]').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-trade') === currentTrade);
        });

        const data = await loadTradeData(currentTrade);
        allModules = data.modules;
        modulesMeta = data.meta;

        renderModules();
        syncVersionBadges();
        initGSAPAmbientAnimations();
        checkPwaInstallOnLoad();

        // Preload Employability Skills bank in background for instant switching
        loadTradeData('es').catch(() => {});
    } catch (error) {
        if (moduleGrid) {
            moduleGrid.innerHTML = `
                <div style="text-align:center; grid-column: 1/-1; padding: 2rem;">
                    <p style="font-size: 1.2rem; color: #f87171;">प्रश्नसंच लोड करण्यात त्रुटी आली. कृपया प्रश्नसंच फाईल तपासा.</p>
                    <p style="font-size: 0.9em; color: var(--text-muted);">${escapeHtml(error.message)}</p>
                </div>`;
        }
        console.error(error);
    }
});

// ==========================================
// PWA (Progressive Web App) & Service Worker
// ==========================================
let deferredInstallPrompt = null;
let pwaPromptShown = false;
let latestAppVersion = APP_VERSION;
let swRegistration = null;
let swUpdateWaiting = false;
let pwaModalMode = 'install'; // 'install' | 'update'
let pendingTestAfterPwa = null;

// Register Service Worker
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js')
            .then(reg => {
                swRegistration = reg;
                console.log('PWA ServiceWorker registered with scope:', reg.scope);
                if (reg.waiting) {
                    swUpdateWaiting = true;
                }
                reg.addEventListener('updatefound', () => {
                    const newWorker = reg.installing;
                    if (!newWorker) return;
                    newWorker.addEventListener('statechange', () => {
                        if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                            swUpdateWaiting = true;
                        }
                    });
                });
            })
            .catch(err => {
                console.warn('PWA ServiceWorker registration failed:', err);
            });
    });
}

function isStandaloneMode() {
    return window.matchMedia('(display-mode: standalone)').matches ||
           window.navigator.standalone === true ||
           (document.referrer && document.referrer.includes('android-app://'));
}

function isAppInstalledOrStandalone() {
    const isStandalone = isStandaloneMode();
    if (isStandalone) {
        localStorage.setItem(PWA_INSTALLED_KEY, 'true');
        if (!localStorage.getItem(PWA_INSTALLED_VERSION_KEY)) {
            localStorage.setItem(PWA_INSTALLED_VERSION_KEY, APP_VERSION);
        }
    }
    const isLocallyMarked = localStorage.getItem(PWA_INSTALLED_KEY) === 'true';
    return isStandalone || isLocallyMarked;
}

function getInstalledAppVersion() {
    return localStorage.getItem(PWA_INSTALLED_VERSION_KEY) || APP_VERSION;
}

async function fetchLatestAppVersion() {
    try {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 1200) : null;
        const res = await fetch(`./version.json?t=${Date.now()}`, {
            cache: 'no-store',
            signal: controller ? controller.signal : undefined
        });
        if (timer) clearTimeout(timer);
        if (res && res.ok) {
            const data = await res.json();
            if (data && data.version) {
                latestAppVersion = String(data.version).trim();
            }
        }
    } catch (e) {
        // Offline or fetch unavailable: fall back to current APP_VERSION
    }
    return latestAppVersion;
}

async function detectBrowserInstalledApps() {
    if ('getInstalledRelatedApps' in navigator) {
        try {
            const relatedApps = await navigator.getInstalledRelatedApps();
            if (relatedApps && relatedApps.length > 0) {
                localStorage.setItem(PWA_INSTALLED_KEY, 'true');
                if (!localStorage.getItem(PWA_INSTALLED_VERSION_KEY)) {
                    localStorage.setItem(PWA_INSTALLED_VERSION_KEY, APP_VERSION);
                }
                return true;
            }
        } catch (e) {
            // ignore if unsupported
        }
    }
    return false;
}

function isLatestVersionInstalled() {
    if (!isAppInstalledOrStandalone()) return false;
    if (swUpdateWaiting) return false;
    return APP_VERSION === latestAppVersion && getInstalledAppVersion() === latestAppVersion;
}

function isIOS() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
}

function hideAllInstallPrompts() {
    const headerInstallBtn = document.getElementById('pwa-header-install-btn');
    if (headerInstallBtn) {
        headerInstallBtn.classList.add('hidden');
        headerInstallBtn.style.setProperty('display', 'none', 'important');
    }
    const modal = document.getElementById('pwa-modal-overlay');
    if (modal) {
        modal.classList.add('hidden');
    }
}

function continuePendingTestAfterPwa() {
    const next = pendingTestAfterPwa;
    pendingTestAfterPwa = null;
    if (next) {
        openTraineeModalDirect(next.moduleKey, next.partIndex, next.titleMr, next.titleEn, next.mode, next.groupModules);
    }
}

// Media query listener to detect when user launches/switches to standalone display mode
if (window.matchMedia) {
    const mqStandalone = window.matchMedia('(display-mode: standalone)');
    if (mqStandalone.addEventListener) {
        mqStandalone.addEventListener('change', (e) => {
            if (e.matches) {
                localStorage.setItem(PWA_INSTALLED_KEY, 'true');
                localStorage.setItem(PWA_INSTALLED_VERSION_KEY, APP_VERSION);
                hideAllInstallPrompts();
            }
        });
    }
}

// Listen for beforeinstallprompt event (Chrome, Edge, Android)
window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;

    // If already installed with latest version, ignore prompts
    if (isLatestVersionInstalled()) {
        hideAllInstallPrompts();
        return;
    }

    // Show header install pill when running in browser and not installed
    if (!isAppInstalledOrStandalone()) {
        const headerInstallBtn = document.getElementById('pwa-header-install-btn');
        if (headerInstallBtn) {
            headerInstallBtn.classList.remove('hidden');
            headerInstallBtn.classList.add('visible');
            headerInstallBtn.style.setProperty('display', 'inline-flex', 'important');
        }
    }
});

// Detect when PWA has been installed
window.addEventListener('appinstalled', () => {
    console.log('PWA installed successfully');
    localStorage.setItem(PWA_INSTALLED_KEY, 'true');
    localStorage.setItem(PWA_INSTALLED_VERSION_KEY, APP_VERSION);
    deferredInstallPrompt = null;
    hideAllInstallPrompts();
    closePwaModal(true);
});

async function checkPwaInstallOnLoad() {
    await Promise.all([fetchLatestAppVersion(), detectBrowserInstalledApps()]);

    // If installed and already on latest version, hide all prompts and ignore
    if (isLatestVersionInstalled()) {
        hideAllInstallPrompts();
        return;
    }

    const headerInstallBtn = document.getElementById('pwa-header-install-btn');
    if (isAppInstalledOrStandalone()) {
        // Older version installed -> update header button label to Update
        if (headerInstallBtn) {
            headerInstallBtn.innerHTML = `<span>🔄</span> अपडेट करा (Update v${escapeHtml(latestAppVersion)})`;
            headerInstallBtn.classList.remove('hidden');
            headerInstallBtn.classList.add('visible');
            headerInstallBtn.style.setProperty('display', 'inline-flex', 'important');
            headerInstallBtn.onclick = () => openPwaInstallPrompt('update');
        }
        return;
    }

    // Not installed: show quick install button on header (and prompt when user selects a test)
    if (isIOS() && headerInstallBtn) {
        headerInstallBtn.classList.remove('hidden');
        headerInstallBtn.classList.add('visible');
        headerInstallBtn.style.setProperty('display', 'inline-flex', 'important');
    }
}

function openPwaInstallPrompt(mode = 'install') {
    if (mode === 'install' && isLatestVersionInstalled()) {
        hideAllInstallPrompts();
        continuePendingTestAfterPwa();
        return;
    }

    pwaModalMode = mode;
    pwaPromptShown = true;
    const modal = document.getElementById('pwa-modal-overlay');
    const titleEl = document.getElementById('pwa-modal-title');
    const versionBadge = document.getElementById('pwa-version-badge');
    const iosBox = document.getElementById('pwa-ios-instructions');
    const manualSteps = document.getElementById('pwa-manual-steps');
    const installBtn = document.getElementById('pwa-confirm-install-btn');
    const alreadyBtn = document.getElementById('pwa-already-installed-btn');
    const laterBtn = document.getElementById('pwa-later-btn');

    if (mode === 'update') {
        if (titleEl) titleEl.textContent = '🔄 नवीन आवृत्ती उपलब्ध / Update Available';
        if (versionBadge) {
            versionBadge.textContent = `Installed: v${getInstalledAppVersion()} ➔ Latest: v${latestAppVersion}`;
            versionBadge.classList.remove('hidden');
        }
        if (iosBox) iosBox.classList.add('hidden');
        if (installBtn) installBtn.innerHTML = `<span>🔄</span> आता अपडेट करा (Update to v${escapeHtml(latestAppVersion)})`;
        if (alreadyBtn) alreadyBtn.style.display = 'none';
        if (laterBtn) laterBtn.textContent = 'नंतर करा / चाचणी सुरू ठेवा (Later)';
    } else {
        if (titleEl) titleEl.textContent = '📲 ॲप इन्स्टॉल करा / Install App';
        if (versionBadge) {
            versionBadge.textContent = `आवृत्ती (Latest Version): v${latestAppVersion}`;
            versionBadge.classList.remove('hidden');
        }
        if (alreadyBtn) alreadyBtn.style.display = '';
        if (laterBtn) laterBtn.textContent = 'नंतर करा / ब्राउझरमध्ये सुरू ठेवा (Later)';

        if (isIOS()) {
            if (iosBox) iosBox.classList.remove('hidden');
            if (manualSteps) {
                manualSteps.innerHTML = `
                    <li>ब्राउझरच्या तळाशी असलेल्या शेअर बटनावर <strong>'Share 📤'</strong> टॅप करा.</li>
                    <li>खाली स्क्रोल करून <strong>'Add to Home Screen ➕'</strong> निवडा.</li>
                `;
            }
            if (installBtn) installBtn.innerHTML = '<span>➕</span> होम स्क्रीनवर जोडा (Add to Home Screen)';
        } else if (!deferredInstallPrompt) {
            if (iosBox) iosBox.classList.remove('hidden');
            if (manualSteps) {
                manualSteps.innerHTML = `
                    <li>ब्राउझर मेनू (<strong>⋮</strong>) किंवा अ‍ॅड्रेस बारमधील <strong>Install ITItest</strong> आयकॉनवर क्लिक करा.</li>
                    <li>अथवा <strong>Add to Home screen / Install app</strong> निवडा.</li>
                `;
            }
            if (installBtn) installBtn.innerHTML = '<span>📥</span> ॲप इन्स्टॉल करा (Install Now)';
        } else {
            if (iosBox) iosBox.classList.add('hidden');
            if (installBtn) installBtn.innerHTML = '<span>📥</span> ॲप इन्स्टॉल करा (Install Now)';
        }
    }

    if (modal) {
        modal.classList.remove('hidden');
        if (window.gsap) {
            const card = modal.querySelector('.pwa-install-card');
            if (card) {
                gsap.fromTo(card, 
                    { scale: 0.85, opacity: 0, y: 30 },
                    { scale: 1, opacity: 1, y: 0, duration: 0.45, ease: 'back.out(1.5)' }
                );
            }
        }
    }
}

function closePwaModal(skipPending = false) {
    const modal = document.getElementById('pwa-modal-overlay');
    if (pwaModalMode === 'update') {
        sessionStorage.setItem('pwa_update_dismissed', 'true');
    } else {
        sessionStorage.setItem('pwa_prompt_dismissed', 'true');
    }

    const finalize = () => {
        if (modal) modal.classList.add('hidden');
        if (!skipPending) {
            continuePendingTestAfterPwa();
        }
    };

    if (modal) {
        if (window.gsap) {
            const card = modal.querySelector('.pwa-install-card');
            if (card) {
                gsap.to(card, {
                    scale: 0.9,
                    opacity: 0,
                    duration: 0.22,
                    ease: 'power2.in',
                    onComplete: finalize
                });
                return;
            }
        }
    }
    finalize();
}

function markAsAlreadyInstalled() {
    localStorage.setItem(PWA_INSTALLED_KEY, 'true');
    localStorage.setItem(PWA_INSTALLED_VERSION_KEY, APP_VERSION);
    hideAllInstallPrompts();
    closePwaModal(false);
}

async function triggerPwaInstall() {
    if (pwaModalMode === 'update') {
        try {
            if (swRegistration) {
                await swRegistration.update();
                if (swRegistration.waiting) {
                    swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
                }
            }
            if ('caches' in window) {
                const keys = await caches.keys();
                await Promise.all(keys.map(k => k !== `ititest-v${latestAppVersion}` ? caches.delete(k) : Promise.resolve()));
            }
            localStorage.setItem(PWA_INSTALLED_KEY, 'true');
            localStorage.setItem(PWA_INSTALLED_VERSION_KEY, latestAppVersion);
        } catch (e) {
            // ignore errors and reload
        }
        window.location.reload();
        return;
    }

    if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        const { outcome } = await deferredInstallPrompt.userChoice;
        console.log(`User response to install prompt: ${outcome}`);
        deferredInstallPrompt = null;
        if (outcome === 'accepted') {
            localStorage.setItem(PWA_INSTALLED_KEY, 'true');
            localStorage.setItem(PWA_INSTALLED_VERSION_KEY, APP_VERSION);
            hideAllInstallPrompts();
            closePwaModal(false);
        } else {
            sessionStorage.setItem('pwa_prompt_dismissed', 'true');
            closePwaModal(false);
        }
    } else if (isIOS()) {
        showExamToast("📱 खालील Share 📤 → Add to Home Screen ➕ स्टेप्स वापरा किंवा Later वर क्लिक करा.");
    } else {
        showExamToast("ℹ️ ब्राउझर मेनू (⋮) मधून Install App निवडा किंवा Later वर क्लिक करून चाचणी द्या.");
    }
}

// Expose functions globally for HTML onclick handlers
window.openPwaInstallPrompt = openPwaInstallPrompt;
window.closePwaModal = closePwaModal;
window.triggerPwaInstall = triggerPwaInstall;
window.markAsAlreadyInstalled = markAsAlreadyInstalled;

// GSAP Ambient & Header Animations
function initGSAPAmbientAnimations() {
    if (!window.gsap) return;

    // Continuous floating ambient background globs
    gsap.to('.background-glob:not(.glob-2)', {
        x: 35,
        y: 40,
        rotation: 12,
        duration: 8.5,
        repeat: -1,
        yoyo: true,
        ease: 'sine.inOut'
    });
    gsap.to('.glob-2', {
        x: -40,
        y: -35,
        rotation: -16,
        duration: 10.5,
        repeat: -1,
        yoyo: true,
        ease: 'sine.inOut'
    });

    // Header elements intro animation
    gsap.from('header .logo', {
        y: -24,
        opacity: 0,
        scale: 0.9,
        duration: 0.75,
        ease: 'back.out(1.7)',
        clearProps: 'transform,opacity'
    });
    gsap.from('header .tagline-text', {
        y: 10,
        opacity: 0,
        letterSpacing: '3px',
        duration: 0.85,
        delay: 0.25,
        ease: 'power3.out',
        clearProps: 'transform,opacity,letterSpacing'
    });
    gsap.fromTo('header .tagline-underline',
        { scaleX: 0, opacity: 0 },
        { scaleX: 1, opacity: 0.9, duration: 0.7, delay: 0.42, ease: 'power2.out' }
    );
    gsap.to('header .tagline-underline', {
        opacity: 0.45,
        scaleX: 0.88,
        duration: 2.2,
        delay: 1.2,
        repeat: -1,
        yoyo: true,
        ease: 'sine.inOut'
    });
    gsap.from('header .subtitle', {
        y: -12,
        opacity: 0,
        duration: 0.6,
        delay: 0.35,
        ease: 'power2.out',
        clearProps: 'transform,opacity'
    });
    gsap.from('.lang-selector-container', {
        y: 15,
        opacity: 0,
        duration: 0.6,
        delay: 0.45,
        ease: 'power2.out',
        clearProps: 'transform,opacity'
    });
}

function shuffleArray(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

// Test Mode Switcher (Part-Wise, Chapter-Wise Exam, Group Test)
function setTestMode(mode) {
    if (mode !== 'chapter' && mode !== 'part' && mode !== 'group') return;
    if (currentView === 'test') {
        showExamToast('🚫 चाचणी सुरू असताना प्रकार बदलता येत नाही (Cannot switch mode during test)');
        return;
    }
    currentTestMode = mode;
    document.querySelectorAll('.mode-pill[data-mode]').forEach(btn => {
        const isActive = btn.getAttribute('data-mode') === mode;
        btn.classList.toggle('active', isActive);
        if (isActive && window.gsap) {
            gsap.fromTo(btn, { scale: 0.92 }, { scale: 1, duration: 0.25, ease: 'back.out(2)' });
        }
    });
    if (currentView === 'modules') {
        renderModules();
    }
}

// Trade Switcher Function
async function setTrade(tradeKey) {
    if (!TRADE_CONFIGS[tradeKey]) return;
    if (currentView === 'test') {
        showExamToast('🚫 चाचणी सुरू असताना विषय बदलता येत नाही (Cannot switch trade during active test)');
        return;
    }
    if (currentTrade === tradeKey && Object.keys(allModules).length > 0 && currentView === 'modules') {
        return;
    }

    if (currentTrade !== tradeKey) {
        selectedGroupModules.clear();
    }
    currentTrade = tradeKey;
    document.querySelectorAll('.trade-pill[data-trade]').forEach(btn => {
        const isActive = btn.getAttribute('data-trade') === tradeKey;
        btn.classList.toggle('active', isActive);
        if (isActive && window.gsap) {
            gsap.fromTo(btn, { scale: 0.92 }, { scale: 1, duration: 0.25, ease: 'back.out(2)' });
        }
    });

    const grid = document.getElementById('module-grid');
    if (grid) {
        grid.innerHTML = `<div class="loading-spinner">प्रश्नसंच लोड होत आहे... Loading Questions...</div>`;
    }

    try {
        const data = await loadTradeData(tradeKey);
        if (currentTrade !== tradeKey) return;
        allModules = data.modules;
        modulesMeta = data.meta;
        renderModules();
    } catch (error) {
        if (grid) {
            grid.innerHTML = `
                <div style="text-align:center; grid-column: 1/-1; padding: 2rem;">
                    <p style="font-size: 1.15rem; color: #f87171;">प्रश्नसंच लोड करण्यात त्रुटी आली.</p>
                    <p style="font-size: 0.9em; color: var(--text-muted);">${escapeHtml(error.message)}</p>
                </div>`;
        }
    }
}

// Language Switcher Function with GSAP feedback
function setLanguage(lang) {
    displayLanguage = lang;
    
    // Update active state on buttons
    document.querySelectorAll('.lang-pill[data-lang]').forEach(btn => {
        const isActive = btn.getAttribute('data-lang') === lang;
        btn.classList.toggle('active', isActive);
        if (isActive && window.gsap) {
            gsap.fromTo(btn, { scale: 0.92 }, { scale: 1, duration: 0.25, ease: 'back.out(2)' });
        }
    });

    // Re-render currently visible view
    if (currentView === 'modules') {
        renderModules();
    } else if (currentView === 'test' && currentQuestions.length > 0) {
        showQuestion(currentQuestionIndex, false);
    } else if (currentView === 'result' && lastCompletedReview) {
        renderResultScreen(lastCompletedReview.score, lastCompletedReview.total);
    }
}

// Module Rendering
function getModeHelperText(mode) {
    if (mode === 'chapter') {
        return 'प्रकरणनिहाय ऑनलाइन परीक्षा • ४५ मिनिटे • ऑनलाइन परीक्षा नियम लागू';
    }
    if (mode === 'group') {
        return 'गट परीक्षा: आवडत्या चाचण्या टिक करून निवडा • २५ यादृच्छिक प्रश्न • ४५ मिनिटे • प्रकरणनिहाय नियम व निकाल लागू';
    }
    return 'संपूर्ण प्रश्नसंच भागनिहाय परीक्षा • ४५ मिनिटे • ऑनलाइन परीक्षा नियम लागू';
}

function getGroupTestTitles(groupKeys) {
    const count = groupKeys.length;
    if (count === 1) {
        const k = groupKeys[0];
        const pool = allModules[k] || [];
        const firstQ = pool[0] || {};
        const mr = (modulesMeta[k] && modulesMeta[k].name_mr) || firstQ.module_mr || k;
        return {
            titleMr: `${mr} (Group Test)`,
            titleEn: `${k} (Group Test)`
        };
    }
    return {
        titleMr: `गट परीक्षा (${count} निवडलेली प्रकरणे / Group Test)`,
        titleEn: `Group Test (${count} Selected Tests)`
    };
}

function updateGroupTestBar() {
    const bar = document.getElementById('group-test-bar');
    if (!bar) return;

    if (currentTestMode !== 'group') {
        bar.classList.add('hidden');
        bar.innerHTML = '';
        return;
    }

    const allKeys = Object.keys(allModules);
    // Prune stale selections not in current trade
    for (const k of Array.from(selectedGroupModules)) {
        if (!allModules[k]) selectedGroupModules.delete(k);
    }

    const selectedKeys = allKeys.filter(k => selectedGroupModules.has(k));
    const totalPoolQuestions = selectedKeys.reduce((sum, k) => sum + ((allModules[k] || []).length), 0);
    const examQuestionCount = Math.min(QUESTIONS_PER_TEST, totalPoolQuestions);
    const allSelected = allKeys.length > 0 && selectedKeys.length === allKeys.length;

    bar.classList.remove('hidden');
    bar.innerHTML = `
        <div class="group-bar-left">
            <label class="group-select-all-label" for="group-select-all-cb">
                <input type="checkbox" id="group-select-all-cb" ${allSelected ? 'checked' : ''} onchange="toggleSelectAllGroupTests(this.checked)">
                <span>सर्व चाचण्या निवडा (Select All Tests)</span>
            </label>
            <span class="group-selection-stats">
                निवडलेले (Selected): <strong>${selectedKeys.length} / ${allKeys.length}</strong>
                • उपलब्ध प्रश्न (Pool): <strong>${totalPoolQuestions}</strong>
                ${selectedKeys.length > 0 ? `• परीक्षा (Exam): <strong>${examQuestionCount} Qs</strong>` : ''}
            </span>
        </div>
        <div class="group-bar-actions">
            ${selectedKeys.length > 0 ? `<button type="button" class="btn btn-secondary group-clear-btn" onclick="toggleSelectAllGroupTests(false)">निवड पुसा (Clear)</button>` : ''}
            <button type="button" id="start-group-test-btn" class="btn btn-primary group-start-btn" onclick="startGroupTest()" ${selectedKeys.length === 0 ? 'disabled' : ''}>
                🚀 गट परीक्षा सुरू करा (Start Group Test${selectedKeys.length > 0 ? ` - ${examQuestionCount} Qs` : ''})
            </button>
        </div>
    `;
}

function syncGroupCardSelectionUI(card, isSelected) {
    if (!card) return;
    card.classList.toggle('group-selected', isSelected);
    const cb = card.querySelector('.group-card-checkbox');
    if (cb) cb.checked = isSelected;
    const tag = card.querySelector('.module-meta-row .module-badge-tag');
    if (tag) tag.textContent = isSelected ? '✅ निवडलेले (Selected)' : 'टिक करा (Tick)';
}

function toggleGroupModuleSelection(modKey) {
    if (!allModules[modKey]) return;
    if (selectedGroupModules.has(modKey)) {
        selectedGroupModules.delete(modKey);
    } else {
        selectedGroupModules.add(modKey);
    }

    const card = document.querySelector(`.module-card[data-group-key="${CSS.escape(modKey)}"]`);
    syncGroupCardSelectionUI(card, selectedGroupModules.has(modKey));
    updateGroupTestBar();
}

function toggleSelectAllGroupTests(selectAll) {
    const allKeys = Object.keys(allModules);
    if (selectAll) {
        allKeys.forEach(k => selectedGroupModules.add(k));
    } else {
        selectedGroupModules.clear();
    }

    document.querySelectorAll('.module-card[data-group-key]').forEach(card => {
        const key = card.getAttribute('data-group-key');
        syncGroupCardSelectionUI(card, selectedGroupModules.has(key));
    });
    updateGroupTestBar();
}

function startGroupTest() {
    const selectedKeys = Object.keys(allModules).filter(k => selectedGroupModules.has(k));
    if (selectedKeys.length === 0) {
        showExamToast('कृपया गट परीक्षेसाठी किमान १ चाचणी निवडा (Please select at least 1 test)');
        return;
    }
    const { titleMr, titleEn } = getGroupTestTitles(selectedKeys);
    promptTraineeModal('__group__', 0, titleMr, titleEn, 'group', selectedKeys);
}

function renderModules() {
    currentView = 'modules';
    const tradeCfg = TRADE_CONFIGS[currentTrade] || TRADE_CONFIGS.copa;
    const modeNoteText = getModeHelperText(currentTestMode);

    const selectionSec = document.getElementById('module-selection');
    if (!selectionSec) {
        mainContainer.innerHTML = `
            <section id="module-selection">
                <div class="section-heading">
                    <h1 id="page-title">मॉड्यूल निवडा / Select a Module</h1>
                    <p id="page-subtitle-info" class="section-sub">${escapeHtml(tradeCfg.subtitleMr)}</p>
                    <div id="test-mode-bar" class="mode-switcher-wrap">
                        <div class="lang-pill-group">
                            <button class="lang-pill mode-pill ${currentTestMode === 'part' ? 'active' : ''}" data-mode="part" onclick="setTestMode('part')">📚 भागनिहाय परीक्षा (Part-Wise Tests)</button>
                            <button class="lang-pill mode-pill ${currentTestMode === 'chapter' ? 'active' : ''}" data-mode="chapter" onclick="setTestMode('chapter')">🎯 प्रकरणनिहाय परीक्षा (Chapter-Wise Exam)</button>
                            <button class="lang-pill mode-pill ${currentTestMode === 'group' ? 'active' : ''}" data-mode="group" onclick="setTestMode('group')">🧩 गट परीक्षा (Group Test)</button>
                        </div>
                        <p id="mode-helper-note" class="mode-note">${modeNoteText}</p>
                    </div>
                </div>
                <div id="group-test-bar" class="group-test-bar hidden"></div>
                <div id="module-grid" class="grid-layout"></div>
            </section>
        `;
    } else {
        const subEl = document.getElementById('page-subtitle-info');
        if (subEl) subEl.textContent = tradeCfg.subtitleMr;
        const noteEl = document.getElementById('mode-helper-note');
        if (noteEl) noteEl.textContent = modeNoteText;
        document.querySelectorAll('.mode-pill[data-mode]').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-mode') === currentTestMode);
        });
    }
    
    updateGroupTestBar();

    const grid = document.getElementById('module-grid');
    if (!grid) return;
    grid.innerHTML = '';

    const moduleKeys = Object.keys(allModules);
    
    moduleKeys.forEach((modKey) => {
        const pool = allModules[modKey];
        const questionCount = pool.length;
        const firstQ = pool[0] || {};
        const modTitleMr = (modulesMeta[modKey] && modulesMeta[modKey].name_mr) || firstQ.module_mr || modKey;
        const modTitleEn = modKey;

        if (currentTestMode === 'group') {
            createGroupSelectableCard(modKey, modTitleMr, modTitleEn, questionCount);
        } else if (currentTestMode === 'chapter') {
            const examCount = Math.min(questionCount, QUESTIONS_PER_TEST);
            const chapterBadge = questionCount > QUESTIONS_PER_TEST
                ? `प्रकरण परीक्षा (${examCount}/${questionCount} Qs)`
                : 'प्रकरण परीक्षा (Chapter Exam)';
            createModuleCard(
                modKey,
                0,
                modTitleMr,
                modTitleEn,
                examCount,
                chapterBadge,
                () => promptTraineeModal(modKey, 0, `${modTitleMr} (Chapter Exam)`, `${modTitleEn} (Chapter Exam)`, 'chapter'),
                'chapter'
            );
        } else {
            const parts = Math.ceil(questionCount / QUESTIONS_PER_TEST);
            if (parts <= 1) {
                createModuleCard(
                    modKey,
                    0,
                    modTitleMr,
                    modTitleEn,
                    questionCount,
                    null,
                    () => promptTraineeModal(modKey, 0, modTitleMr, modTitleEn, 'part'),
                    'part'
                );
            } else {
                for (let i = 0; i < parts; i++) {
                    const start = i * QUESTIONS_PER_TEST;
                    const end = Math.min((i + 1) * QUESTIONS_PER_TEST, questionCount);
                    const count = end - start;
                    const partLabel = `भाग ${i + 1} (Part ${i + 1})`;
                    createModuleCard(
                        modKey,
                        i,
                        modTitleMr,
                        modTitleEn,
                        count,
                        partLabel,
                        () => promptTraineeModal(modKey, i, `${modTitleMr} - ${partLabel}`, `${modTitleEn} - (Part ${i + 1})`, 'part'),
                        'part'
                    );
                }
            }
        }
    });

    // Staggered cascade entrance for module cards
    if (window.gsap) {
        gsap.from('#module-grid .module-card', {
            opacity: 0,
            y: 28,
            scale: 0.95,
            stagger: 0.035,
            duration: 0.45,
            ease: 'power2.out',
            clearProps: 'transform,opacity'
        });
    }
}

function createGroupSelectableCard(moduleKey, titleMr, titleEn, count) {
    const grid = document.getElementById('module-grid');
    const card = document.createElement('div');
    const isSelected = selectedGroupModules.has(moduleKey);
    card.className = `module-card group-selectable-card ${isSelected ? 'group-selected' : ''}`;
    card.setAttribute('data-group-key', moduleKey);

    const safeMr = escapeHtml(titleMr);
    const safeEn = escapeHtml(titleEn);
    let titleHtml = '';
    if (displayLanguage === 'mr') {
        titleHtml = `<div class="module-title-mr">${safeMr}</div>`;
    } else if (displayLanguage === 'en') {
        titleHtml = `<div class="module-title-mr" style="font-family:'Outfit', sans-serif;">${safeEn}</div>`;
    } else {
        titleHtml = `
            <div class="module-title-mr">${safeMr}</div>
            <div class="module-title-en">${safeEn}</div>
        `;
    }

    card.innerHTML = `
        <div class="group-card-top">
            <div class="group-card-title-wrap">${titleHtml}</div>
            <label class="group-checkbox-wrap" title="चाचणी निवडा / Select test">
                <input type="checkbox" class="group-card-checkbox" ${isSelected ? 'checked' : ''} aria-label="Select ${safeEn}">
                <span class="group-checkbox-visual"></span>
            </label>
        </div>
        <div class="module-meta-row">
            <span class="module-count-badge">📝 ${count} प्रश्न (Pool)</span>
            <span class="module-badge-tag">${isSelected ? '✅ निवडलेले (Selected)' : 'टिक करा (Tick)'}</span>
        </div>
    `;

    const cb = card.querySelector('.group-card-checkbox');
    if (cb) {
        cb.addEventListener('click', (e) => e.stopPropagation());
        cb.addEventListener('change', () => toggleGroupModuleSelection(moduleKey));
    }
    card.addEventListener('click', (e) => {
        if (e.target && e.target.closest('.group-checkbox-wrap')) return;
        toggleGroupModuleSelection(moduleKey);
    });
    grid.appendChild(card);
}

function createModuleCard(moduleKey, partIndex, titleMr, titleEn, count, partLabel, onClickHandler, mode = currentTestMode) {
    const grid = document.getElementById('module-grid');
    const card = document.createElement('div');
    card.className = 'module-card';

    let titleHtml = '';
    const safeMr = escapeHtml(titleMr);
    const safeEn = escapeHtml(titleEn);
    const safePart = partLabel ? escapeHtml(partLabel) : '';
    if (displayLanguage === 'mr') {
        titleHtml = `<div class="module-title-mr">${safeMr} ${safePart ? `<span class="module-badge-tag">${safePart}</span>` : ''}</div>`;
    } else if (displayLanguage === 'en') {
        titleHtml = `<div class="module-title-mr" style="font-family:'Outfit', sans-serif;">${safeEn} ${safePart ? `<span class="module-badge-tag">${safePart}</span>` : ''}</div>`;
    } else {
        // Both
        titleHtml = `
            <div class="module-title-mr">${safeMr} ${safePart ? `<span class="module-badge-tag">${safePart}</span>` : ''}</div>
            <div class="module-title-en">${safeEn}</div>
        `;
    }

    card.innerHTML = `
        <div>
            ${titleHtml}
        </div>
        <div class="module-meta-row">
            <span class="module-count-badge">📝 ${count} प्रश्न | ⏱️ ४५ मि. (45 Mins)</span>
            <span class="module-badge-tag">सुरु करा ➔</span>
        </div>
    `;
    card.onclick = onClickHandler;
    grid.appendChild(card);
}

// Trainee Modal Management with Install & Version Check on Test Selection
async function promptTraineeModal(moduleKey, partIndex = 0, titleMr = '', titleEn = '', mode = currentTestMode, groupModules = null) {
    // Check installed status & live latest version when user selects a test
    await Promise.all([fetchLatestAppVersion(), detectBrowserInstalledApps()]);

    if (isLatestVersionInstalled()) {
        // Already installed and up-to-date -> ignore install/update prompt
        openTraineeModalDirect(moduleKey, partIndex, titleMr, titleEn, mode, groupModules);
        return;
    }

    if (isAppInstalledOrStandalone()) {
        // Installed, but older version or waiting SW detected
        if (!sessionStorage.getItem('pwa_update_dismissed')) {
            pendingTestAfterPwa = { moduleKey, partIndex, titleMr, titleEn, mode, groupModules };
            openPwaInstallPrompt('update');
            return;
        }
    } else if (!sessionStorage.getItem('pwa_prompt_dismissed')) {
        // Running via web link and not installed yet -> ask user to install app on selecting test
        pendingTestAfterPwa = { moduleKey, partIndex, titleMr, titleEn, mode, groupModules };
        openPwaInstallPrompt('install');
        return;
    }

    openTraineeModalDirect(moduleKey, partIndex, titleMr, titleEn, mode, groupModules);
}

function openTraineeModalDirect(moduleKey, partIndex = 0, titleMr = '', titleEn = '', mode = currentTestMode, groupModules = null) {
    pendingTestConfig = { moduleKey, partIndex, titleMr, titleEn, mode, groupModules };
    
    const overlay = document.getElementById('trainee-modal-overlay');
    const infoEl = document.getElementById('modal-test-info');
    const nameInput = document.getElementById('trainee-name');
    const tradeInput = document.getElementById('trainee-trade');
    const itiInput = document.getElementById('trainee-iti');
    const rulesAgreeEl = document.getElementById('rules-agree-checkbox');
    const traineeForm = document.getElementById('trainee-form');

    if (infoEl) {
        infoEl.textContent = `📝 ${titleMr || moduleKey} | ⏱️ ४५ मिनिटे`;
    }

    // Always clear all input fields so only placeholders are displayed
    if (traineeForm) traineeForm.reset();
    if (nameInput) nameInput.value = '';
    if (tradeInput) tradeInput.value = '';
    if (itiInput) itiInput.value = '';
    if (rulesAgreeEl) rulesAgreeEl.checked = false;

    if (overlay) {
        overlay.classList.remove('hidden');
        const modalCard = overlay.querySelector('.modal-card');

        if (window.gsap && modalCard) {
            gsap.killTweensOf([overlay, modalCard]);
            gsap.fromTo(overlay, 
                { opacity: 0 }, 
                { opacity: 1, duration: 0.28, ease: 'power2.out' }
            );
            gsap.fromTo(modalCard, 
                { opacity: 0, scale: 0.82, y: 25 }, 
                { opacity: 1, scale: 1, y: 0, duration: 0.42, ease: 'back.out(1.5)', clearProps: 'transform,opacity' }
            );
            gsap.fromTo('.form-group', 
                { opacity: 0, x: -18 }, 
                { opacity: 1, x: 0, stagger: 0.06, duration: 0.35, delay: 0.1, ease: 'power2.out', clearProps: 'transform,opacity' }
            );
            gsap.fromTo('.modal-actions .btn', 
                { opacity: 0, y: 15 }, 
                { opacity: 1, y: 0, stagger: 0.08, duration: 0.3, delay: 0.22, ease: 'power2.out', clearProps: 'transform,opacity' }
            );
        }

        // Auto focus the first field
        setTimeout(() => {
            if (nameInput) nameInput.focus();
        }, 120);
    }
}

function closeTraineeModal() {
    const overlay = document.getElementById('trainee-modal-overlay');
    const modalCard = overlay ? overlay.querySelector('.modal-card') : null;
    const traineeForm = document.getElementById('trainee-form');
    if (traineeForm) traineeForm.reset();
    pendingTestConfig = null;

    if (window.gsap && overlay && modalCard) {
        gsap.to(modalCard, {
            opacity: 0,
            scale: 0.85,
            y: 20,
            duration: 0.22,
            ease: 'power2.in'
        });
        gsap.to(overlay, {
            opacity: 0,
            duration: 0.22,
            ease: 'power2.in',
            onComplete: () => {
                overlay.classList.add('hidden');
                gsap.set([overlay, modalCard], { clearProps: 'all' });
            }
        });
    } else if (overlay) {
        overlay.classList.add('hidden');
    }
}

function handleTraineeSubmit(event) {
    if (event) event.preventDefault();
    const nameInput = document.getElementById('trainee-name');
    const tradeInput = document.getElementById('trainee-trade');
    const itiInput = document.getElementById('trainee-iti');
    const rulesAgreeEl = document.getElementById('rules-agree-checkbox');

    const name = nameInput ? nameInput.value.trim() : '';
    const trade = tradeInput ? tradeInput.value.trim() : '';
    const iti = itiInput ? itiInput.value.trim() : '';

    if (!name || !trade || !iti) {
        showExamToast("कृपया सर्व माहिती भरा (Please fill Name, Trade, and ITI)");
        return;
    }

    if (rulesAgreeEl && !rulesAgreeEl.checked) {
        showExamToast("कृपया ऑनलाइन परीक्षा नियम मान्य करा (Please agree to the Online Test Rules)");
        rulesAgreeEl.focus();
        return;
    }

    // Save profile to state and storage
    currentTrainee = { name, trade, iti };
    localStorage.setItem('trainee_name', name);
    localStorage.setItem('trainee_trade', trade);
    localStorage.setItem('trainee_iti', iti);

    const config = pendingTestConfig;
    const overlay = document.getElementById('trainee-modal-overlay');
    const modalCard = overlay ? overlay.querySelector('.modal-card') : null;
    pendingTestConfig = null;

    // Request fullscreen synchronously inside the form submit user gesture
    if (config) {
        requestAppFullscreen();
    }

    if (window.gsap && overlay && modalCard) {
        gsap.to(modalCard, {
            opacity: 0,
            scale: 0.88,
            y: -20,
            duration: 0.22,
            ease: 'power2.in'
        });
        gsap.to(overlay, {
            opacity: 0,
            duration: 0.22,
            ease: 'power2.in',
            onComplete: () => {
                overlay.classList.add('hidden');
                gsap.set([overlay, modalCard], { clearProps: 'all' });
                if (config) {
                    startTest(config.moduleKey, config.partIndex, config.mode || currentTestMode, config.groupModules);
                }
            }
        });
    } else {
        if (overlay) overlay.classList.add('hidden');
        if (config) {
            startTest(config.moduleKey, config.partIndex, config.mode || currentTestMode, config.groupModules);
        }
    }
}

// Start Test
function startTest(moduleKey, partIndex = 0, mode = currentTestMode, groupModules = null) {
    currentView = 'test';
    currentModuleKey = moduleKey;
    currentPartIndex = partIndex;
    currentTestModeSnapshot = mode;

    if (mode === 'group') {
        const keys = Array.isArray(groupModules) && groupModules.length > 0
            ? groupModules
            : currentGroupModules;
        currentGroupModules = [...keys];
        const combinedPool = currentGroupModules.flatMap(k => allModules[k] || []);
        currentQuestions = shuffleArray(combinedPool).slice(0, Math.min(QUESTIONS_PER_TEST, combinedPool.length));
    } else if (mode === 'chapter') {
        const pool = allModules[moduleKey] || [];
        currentGroupModules = [];
        currentQuestions = shuffleArray(pool).slice(0, Math.min(QUESTIONS_PER_TEST, pool.length));
    } else {
        const pool = allModules[moduleKey] || [];
        currentGroupModules = [];
        const startIndex = partIndex * QUESTIONS_PER_TEST;
        const endIndex = Math.min(startIndex + QUESTIONS_PER_TEST, pool.length);
        const selectedQuestions = pool.slice(startIndex, endIndex);
        currentQuestions = shuffleArray(selectedQuestions);
    }

    userAnswers = {};
    currentQuestionIndex = 0;
    violationCount = 0;
    violationLog = [];
    lastAutoSubmitReason = null;
    isTestTransitioning = false;

    recordAttemptStart(moduleKey, partIndex, mode);
    renderTestInterface();
    enableExamSecurity();
}

function getActiveTestDisplayTitle() {
    if (currentTestModeSnapshot === 'group') {
        return getGroupTestTitles(currentGroupModules).titleMr;
    }
    return (modulesMeta[currentModuleKey] && modulesMeta[currentModuleKey].name_mr) || currentModuleKey;
}

function renderTestInterface() {
    const modTitleMr = getActiveTestDisplayTitle();

    mainContainer.innerHTML = `
        <div class="test-container">
            <!-- Trainee Details Banner -->
            <div class="trainee-badge-bar">
                <div class="trainee-badge-items">
                    <span class="trainee-badge-item">👤 <strong>${escapeHtml(currentTrainee.name || 'प्रशिक्षणार्थी')}</strong></span>
                    <span class="trainee-badge-item">⚙️ <strong>${escapeHtml(currentTrainee.trade || '-')}</strong></span>
                    <span class="trainee-badge-item">🏛️ <strong>${escapeHtml(currentTrainee.iti || '-')}</strong></span>
                </div>
                <span style="font-size: 0.85rem; color: var(--primary-light); font-weight: 600;">📖 ${escapeHtml(modTitleMr)}</span>
            </div>

            <div class="test-header-bar">
                <button class="btn btn-secondary" onclick="requestExitConfirmation()">⬅ बाहेर पडा / Exit</button>
                <div class="test-header-right">
                    <div class="violation-pill" id="violation-counter" title="Tab-switch / Fullscreen violations">⚠️ 0 / ${MAX_VIOLATIONS}</div>
                    <div class="timer" id="timer">⏱ 45:00</div>
                </div>
            </div>
            
            <div id="question-area">
                <!-- Question injected here -->
            </div>

            <div class="controls">
                <button id="prev-btn" class="btn btn-secondary" onclick="prevQuestion()" disabled>मागील (Previous)</button>
                <span id="progress-text" style="font-weight:600; font-size:1.05rem;">1 / ${currentQuestions.length}</span>
                <button id="next-btn" class="btn" onclick="nextQuestion()">पुढील (Next)</button>
            </div>
        </div>
    `;

    if (window.gsap) {
        gsap.from('.trainee-badge-bar', { opacity: 0, y: -20, duration: 0.4, ease: 'power2.out' });
        gsap.from('.test-header-bar', { opacity: 0, y: -15, duration: 0.4, delay: 0.08, ease: 'power2.out' });
        gsap.from('.controls', { opacity: 0, y: 20, duration: 0.4, delay: 0.15, ease: 'power2.out' });
    }

    startTimer();
    showQuestion(0, true);
}

function exitTestToModules() {
    isTestTransitioning = true;
    if (timerInterval) clearInterval(timerInterval);
    disableExamSecurity();
    exitAppFullscreen();
    if (window.gsap) {
        gsap.to('.test-container', {
            opacity: 0,
            y: 20,
            duration: 0.25,
            ease: 'power2.in',
            onComplete: () => {
                renderModules();
            }
        });
    } else {
        renderModules();
    }
}

function showQuestion(index, animate = true) {
    currentQuestionIndex = index;
    const q = currentQuestions[index];
    const questionArea = document.getElementById('question-area');
    if (!questionArea) return;

    // Build question text based on language mode
    let questionTextHtml = '';
    const qMr = escapeHtml(q.question_mr || q.question);
    const qEn = escapeHtml(q.question || '');

    if (displayLanguage === 'mr') {
        questionTextHtml = `<div class="question-text-mr">${index + 1}. ${qMr}</div>`;
    } else if (displayLanguage === 'en') {
        questionTextHtml = `<div class="question-text-mr" style="font-family:'Outfit', sans-serif;">${index + 1}. ${qEn}</div>`;
    } else {
        // Both
        questionTextHtml = `
            <div class="question-text-mr">${index + 1}. ${qMr}</div>
            <div class="question-text-en">${qEn}</div>
        `;
    }

    // Build options
    const optLetters = ['A', 'B', 'C', 'D'];
    const optionsHtml = q.options.map((rawOptEn, i) => {
        const rawOptMr = (q.options_mr && q.options_mr[i]) ? q.options_mr[i] : rawOptEn;
        const optEn = escapeHtml(rawOptEn);
        const optMr = escapeHtml(rawOptMr);
        const isSelected = userAnswers[index] === i;
        
        let optTextHtml = '';
        if (displayLanguage === 'mr') {
            optTextHtml = `<div class="opt-mr">${optMr}</div>`;
        } else if (displayLanguage === 'en') {
            optTextHtml = `<div class="opt-mr" style="font-family:'Outfit', sans-serif;">${optEn}</div>`;
        } else {
            optTextHtml = `
                <div class="opt-mr">${optMr}</div>
                <div class="opt-en">${optEn}</div>
            `;
        }

        return `
            <button class="option-btn ${isSelected ? 'selected' : ''}" onclick="selectAnswer(${index}, ${i})">
                <div class="opt-key">${optLetters[i]}</div>
                <div class="opt-content">
                    ${optTextHtml}
                </div>
            </button>
        `;
    }).join('');

    const lessonBadge = q.lesson_mr 
        ? `<div class="lesson-badge">📖 ${escapeHtml(q.lesson_mr)}</div>` 
        : (q.lesson ? `<div class="lesson-badge">📖 ${escapeHtml(q.lesson)}</div>` : '');

    questionArea.innerHTML = `
        <div class="question-card">
            ${lessonBadge}
            ${questionTextHtml}
            <div class="options-grid">
                ${optionsHtml}
            </div>
        </div>
    `;

    // Update buttons
    const prevBtn = document.getElementById('prev-btn');
    if (prevBtn) prevBtn.disabled = index === 0;

    const nextBtn = document.getElementById('next-btn');
    if (nextBtn) {
        if (index === currentQuestions.length - 1) {
            nextBtn.textContent = 'चाचणी सबमिट करा (Submit Test)';
            nextBtn.onclick = requestSubmitConfirmation;
        } else {
            nextBtn.textContent = 'पुढील (Next)';
            nextBtn.onclick = nextQuestion;
        }
    }

    const progEl = document.getElementById('progress-text');
    if (progEl) {
        progEl.textContent = `प्रश्न ${index + 1} / ${currentQuestions.length}`;
    }

    // GSAP Question Card and Options Entrance Animation
    if (animate && window.gsap) {
        gsap.fromTo('#question-area .question-card', 
            { opacity: 0, x: 22 }, 
            { opacity: 1, x: 0, duration: 0.32, ease: 'power2.out', clearProps: 'transform,opacity' }
        );
        gsap.fromTo('.option-btn', 
            { opacity: 0, y: 14 }, 
            { opacity: 1, y: 0, stagger: 0.05, duration: 0.28, ease: 'power2.out', clearProps: 'transform,opacity' }
        );
    }
}

function selectAnswer(qIndex, optionIndex) {
    userAnswers[qIndex] = optionIndex;
    showQuestion(qIndex, false); // Re-render to show selection state without re-triggering card slide
    
    // Tactile bouncy feedback on clicked option
    if (window.gsap) {
        const buttons = document.querySelectorAll('.option-btn');
        if (buttons && buttons[optionIndex]) {
            gsap.fromTo(buttons[optionIndex], 
                { scale: 0.95 }, 
                { scale: 1, duration: 0.25, ease: 'back.out(2.5)' }
            );
        }
    }
}

function scrollQuestionIntoView() {
    const qArea = document.getElementById('question-area');
    if (!qArea) return;
    const rect = qArea.getBoundingClientRect();
    if (rect.top < 12 || rect.top > window.innerHeight * 0.45) {
        qArea.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
}

function nextQuestion() {
    if (currentQuestionIndex < currentQuestions.length - 1) {
        currentQuestionIndex++;
        showQuestion(currentQuestionIndex, true);
        scrollQuestionIntoView();
    }
}

function prevQuestion() {
    if (currentQuestionIndex > 0) {
        currentQuestionIndex--;
        showQuestion(currentQuestionIndex, true);
        scrollQuestionIntoView();
    }
}

// 45-Minute Countdown Timer
let timeRemaining = TEST_DURATION_SECONDS;

function startTimer() {
    timeRemaining = TEST_DURATION_SECONDS;
    if (timerInterval) clearInterval(timerInterval);
    updateTimerDisplay();

    timerInterval = setInterval(() => {
        timeRemaining--;
        if (timeRemaining <= 0) {
            timeRemaining = 0;
            updateTimerDisplay();
            clearInterval(timerInterval);
            submitTest('timeout');
        } else {
            updateTimerDisplay();
        }
    }, 1000);
}

function updateTimerDisplay() {
    const mins = Math.floor(timeRemaining / 60).toString().padStart(2, '0');
    const secs = (timeRemaining % 60).toString().padStart(2, '0');
    const timerEl = document.getElementById('timer');
    if (timerEl) {
        timerEl.textContent = `⏱ ${mins}:${secs}`;
        if (timeRemaining <= 300) { // Under 5 minutes
            timerEl.classList.add('timer-warning');
        } else {
            timerEl.classList.remove('timer-warning');
        }
        if (timeRemaining <= 60) { // Under 1 minute
            timerEl.classList.add('timer-danger');
        } else {
            timerEl.classList.remove('timer-danger');
        }
    }
}

function submitTest(autoReason = null) {
    if (isTestTransitioning) return;
    isTestTransitioning = true;
    if (timerInterval) clearInterval(timerInterval);
    disableExamSecurity();
    closeConfirmModal();
    closeProctorWarningModal();
    exitAppFullscreen();
    currentView = 'result';
    lastAutoSubmitReason = autoReason;

    let score = 0;
    const total = currentQuestions.length;
    const optLetters = ['A', 'B', 'C', 'D'];

    currentQuestions.forEach((q, i) => {
        const userChoiceIndex = userAnswers[i];
        const correctLetter = q.answer_letter || 'A';
        const correctIndex = optLetters.indexOf(correctLetter.trim().toUpperCase());
        
        if (userChoiceIndex !== undefined && userChoiceIndex === correctIndex) {
            score++;
        }
    });

    const percentage = total > 0 ? Math.round((score / total) * 100) : 0;
    const passed = percentage >= PASSING_PERCENTAGE;
    const groupTitleMr = currentTestModeSnapshot === 'group' ? getGroupTestTitles(currentGroupModules).titleMr : null;
    saveHistoryRecord({
        tradeCategory: currentTrade,
        testMode: currentTestModeSnapshot,
        moduleKey: currentModuleKey,
        partIndex: currentPartIndex,
        groupModules: currentTestModeSnapshot === 'group' ? [...currentGroupModules] : null,
        groupTitleMr,
        traineeName: currentTrainee.name,
        trade: currentTrainee.trade,
        iti: currentTrainee.iti,
        score,
        total,
        percentage,
        passed,
        violations: violationCount,
        autoSubmitReason: lastAutoSubmitReason,
        timestamp: new Date().toISOString()
    });

    lastCompletedReview = { score, total };
    renderResultScreen(score, total);
}

function getActiveTestPartSuffix() {
    if (currentTestModeSnapshot === 'chapter') return ' (Chapter Exam)';
    if (currentTestModeSnapshot === 'group') return '';
    return currentPartIndex > 0 ? ` (Part ${currentPartIndex + 1})` : '';
}

function renderResultScreen(score, total) {
    const percentage = total > 0 ? Math.round((score / total) * 100) : 0;
    const passed = percentage >= PASSING_PERCENTAGE;
    const optLetters = ['A', 'B', 'C', 'D'];
    const modTitleMr = getActiveTestDisplayTitle();
    const partSuffix = getActiveTestPartSuffix();
    let autoSubmitBannerHtml = '';
    if (lastAutoSubmitReason === 'violations') {
        autoSubmitBannerHtml = `<div class="auto-submit-banner">🚨 ३ वेळा परीक्षा नियम भंग (टॅब बदल / फुलस्क्रीन बाहेर) झाल्यामुळे चाचणी आपोआप सबमिट झाली आहे. (Auto-submitted after ${MAX_VIOLATIONS} proctoring violations.)</div>`;
    } else if (lastAutoSubmitReason === 'timeout') {
        autoSubmitBannerHtml = `<div class="auto-submit-banner">⏰ ४५ मिनिटांची वेळ संपल्यामुळे चाचणी आपोआप सबमिट झाली आहे. (Auto-submitted on time expiry.)</div>`;
    }
    const now = new Date();
    const examDateTime = now.toLocaleDateString('mr-IN', { day: '2-digit', month: '2-digit', year: 'numeric' }) + ' ' + now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });

    let reviewHtml = `
        <div class="review-section">
            <h2>तपशीलवार प्रश्न व उत्तरे पुनरावलोकन / Detailed Review</h2>
    `;

    currentQuestions.forEach((q, i) => {
        const userChoiceIndex = userAnswers[i];
        const correctLetter = (q.answer_letter || 'A').trim().toUpperCase();
        const correctIndex = optLetters.indexOf(correctLetter);
        const isAnswered = (userChoiceIndex !== undefined && userChoiceIndex >= 0);
        const isCorrect = (isAnswered && userChoiceIndex === correctIndex);

        let userChoiceText = 'उत्तर दिले नाही (Not Answered)';
        if (isAnswered) {
            const letter = optLetters[userChoiceIndex];
            const optEn = escapeHtml(q.options[userChoiceIndex] || '');
            const optMr = escapeHtml((q.options_mr && q.options_mr[userChoiceIndex]) ? q.options_mr[userChoiceIndex] : (q.options[userChoiceIndex] || ''));
            if (displayLanguage === 'mr') {
                userChoiceText = `[${letter}] ${optMr}`;
            } else if (displayLanguage === 'en') {
                userChoiceText = `[${letter}] ${optEn}`;
            } else {
                userChoiceText = `[${letter}] ${optMr} <span style="font-size:0.85em; opacity:0.85;">(${optEn})</span>`;
            }
        }

        const rawCorrectEn = q.options[correctIndex] || q.answer;
        const rawCorrectMr = (q.options_mr && q.options_mr[correctIndex]) ? q.options_mr[correctIndex] : (q.answer_mr || rawCorrectEn);
        const correctOptEn = escapeHtml(rawCorrectEn);
        const correctOptMr = escapeHtml(rawCorrectMr);
        let correctText = '';
        if (displayLanguage === 'mr') {
            correctText = `[${correctLetter}] ${correctOptMr}`;
        } else if (displayLanguage === 'en') {
            correctText = `[${correctLetter}] ${correctOptEn}`;
        } else {
            correctText = `[${correctLetter}] ${correctOptMr} <span style="font-size:0.85em; opacity:0.85;">(${correctOptEn})</span>`;
        }

        const qMr = escapeHtml(q.question_mr || q.question);
        const qEn = escapeHtml(q.question || '');

        let questionReviewText = '';
        if (displayLanguage === 'mr') {
            questionReviewText = `<div class="review-question-mr">${i + 1}. ${qMr}</div>`;
        } else if (displayLanguage === 'en') {
            questionReviewText = `<div class="review-question-mr" style="font-family:'Outfit', sans-serif;">${i + 1}. ${qEn}</div>`;
        } else {
            questionReviewText = `
                <div class="review-question-mr">${i + 1}. ${qMr}</div>
                <div class="review-question-en">${qEn}</div>
            `;
        }

        const borderClass = isCorrect ? 'correct-border' : (isAnswered ? 'wrong-border' : 'wrong-border');
        const userStatusIcon = isCorrect ? '✅' : (isAnswered ? '❌' : '⚠️');
        const userTextClass = isCorrect ? 'text-pass' : (isAnswered ? 'text-fail' : 'text-fail');

        reviewHtml += `
            <div class="review-item ${borderClass}">
                ${questionReviewText}
                <div class="review-details">
                    <div class="review-answer-row">
                        <span class="review-tag">${userStatusIcon} तुमचे उत्तर (Your Answer):</span>
                        <span class="${userTextClass}">${userChoiceText}</span>
                    </div>
                    <div class="review-answer-row">
                        <span class="review-tag">🎯 अचूक उत्तर (Correct Answer):</span>
                        <span class="text-pass">${correctText}</span>
                    </div>
                </div>
            </div>
        `;
    });

    reviewHtml += `</div>`;

    mainContainer.innerHTML = `
        <div class="test-container">
            <div class="result-card">
                <!-- User Details Card -->
                <div class="trainee-result-card">
                    <div>
                        <div class="trainee-result-field">प्रशिक्षणार्थी नाव / Name</div>
                        <div class="trainee-result-val">👤 ${escapeHtml(currentTrainee.name || 'प्रशिक्षणार्थी')}</div>
                    </div>
                    <div>
                        <div class="trainee-result-field">व्यवसाय / Trade</div>
                        <div class="trainee-result-val">⚙️ ${escapeHtml(currentTrainee.trade || '-')}</div>
                    </div>
                    <div>
                        <div class="trainee-result-field">आयटीआय संस्था / ITI</div>
                        <div class="trainee-result-val">🏛️ ${escapeHtml(currentTrainee.iti || '-')}</div>
                    </div>
                    <div>
                        <div class="trainee-result-field">चाचणी / Test Name</div>
                        <div class="trainee-result-val">📖 ${escapeHtml(modTitleMr + partSuffix)}</div>
                    </div>
                </div>

                ${autoSubmitBannerHtml}

                <!-- Score Meter -->
                <div class="score-circle ${passed ? 'pass' : 'fail'}" style="--score: 0" data-score="0"></div>
                
                <div class="pass-status ${passed ? 'pass' : 'fail'}">
                    ${passed ? '🎉 उत्तीर्ण! (PASS)' : '⚠️ अनुत्तीर्ण (FAIL)'}
                </div>

                <!-- Marks & Percentage Stats Grid -->
                <div class="result-stat-grid">
                    <div class="result-stat-box">
                        <div class="stat-title">मिळालेले गुण (Obtained)</div>
                        <div id="stat-obtained-score" class="stat-value" style="color:${passed ? '#4ade80' : '#f87171'};">0 / ${total}</div>
                    </div>
                    <div class="result-stat-box">
                        <div class="stat-title">टक्केवारी (Percentage)</div>
                        <div id="stat-percentage-val" class="stat-value">0%</div>
                    </div>
                    <div class="result-stat-box">
                        <div class="stat-title">उत्तीर्ण निकष (Passing)</div>
                        <div class="stat-value">${PASSING_PERCENTAGE}%</div>
                    </div>
                    <div class="result-stat-box">
                        <div class="stat-title">अंतिम निकाल (Result)</div>
                        <div class="stat-value">
                            ${passed ? '<span class="result-badge-pass">PASS</span>' : '<span class="result-badge-fail">FAIL</span>'}
                        </div>
                    </div>
                    <div class="result-stat-box">
                        <div class="stat-title">नियम भंग (Violations)</div>
                        <div class="stat-value" style="color:${violationCount > 0 ? '#fbbf24' : '#4ade80'};">${violationCount} / ${MAX_VIOLATIONS}</div>
                    </div>
                </div>

                <!-- Actions: PDF Download & Navigation Buttons -->
                <div class="result-actions">
                    <button id="download-pdf-btn" class="btn btn-download-pdf" onclick="downloadResultPDF()">
                        <span>📥</span> निकाल PDF डाउनलोड करा (Download PDF)
                    </button>
                    <button class="btn btn-primary" onclick="renderModules()">
                        <span>📚</span> सर्व मॉड्यूल्स पहा (All Modules)
                    </button>
                    <button class="btn btn-secondary" onclick="retakeTest()"><span>🔄</span> ही चाचणी पुन्हा द्या (Retake)</button>
                </div>
            </div>

            ${reviewHtml}
        </div>
    `;

    animateResultScreen(score, total, percentage, passed);
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

// GSAP Animated Result Screen
function animateResultScreen(score, total, percentage, passed) {
    if (!window.gsap) {
        // Fallback if GSAP is unavailable
        const scoreCircle = document.querySelector('.score-circle');
        if (scoreCircle) {
            scoreCircle.style.setProperty('--score', percentage);
            scoreCircle.setAttribute('data-score', percentage);
        }
        const scoreValEl = document.getElementById('stat-obtained-score');
        if (scoreValEl) scoreValEl.textContent = `${score} / ${total}`;
        const pctValEl = document.getElementById('stat-percentage-val');
        if (pctValEl) pctValEl.textContent = `${percentage}%`;
        return;
    }

    // Result Card Pop Entrance
    gsap.from('.result-card', {
        opacity: 0,
        scale: 0.9,
        y: 35,
        duration: 0.55,
        ease: 'back.out(1.2)'
    });

    gsap.from('.trainee-result-card', {
        opacity: 0,
        y: -15,
        duration: 0.45,
        delay: 0.15,
        ease: 'power2.out'
    });

    // Score Meter & Number Counter Smooth Rollup
    const scoreCounter = { currentScore: 0, currentPct: 0 };
    gsap.to(scoreCounter, {
        currentScore: score,
        currentPct: percentage,
        duration: 1.25,
        delay: 0.2,
        ease: 'power2.out',
        onUpdate: () => {
            const curPct = Math.round(scoreCounter.currentPct);
            const curScore = Math.round(scoreCounter.currentScore);
            const scoreCircle = document.querySelector('.score-circle');
            if (scoreCircle) {
                scoreCircle.style.setProperty('--score', curPct);
                scoreCircle.setAttribute('data-score', curPct);
            }
            const scoreValEl = document.getElementById('stat-obtained-score');
            if (scoreValEl) scoreValEl.textContent = `${curScore} / ${total}`;
            const pctValEl = document.getElementById('stat-percentage-val');
            if (pctValEl) pctValEl.textContent = `${curPct}%`;
        }
    });

    // Pass / Fail badge elastic pop
    gsap.from('.pass-status', {
        opacity: 0,
        scale: 0.2,
        duration: 0.75,
        delay: 0.35,
        ease: 'elastic.out(1.15, 0.5)'
    });

    // Stat boxes stagger entrance
    gsap.from('.result-stat-box', {
        opacity: 0,
        y: 22,
        stagger: 0.08,
        duration: 0.45,
        delay: 0.35,
        ease: 'power2.out'
    });

    // Ensure action buttons are immediately 100% visible and pop into view
    gsap.set('.result-actions .btn', { opacity: 1, visibility: 'visible' });
    gsap.from('.result-actions .btn', {
        scale: 0.95,
        stagger: 0.08,
        duration: 0.35,
        delay: 0.2,
        ease: 'back.out(2)',
        clearProps: 'all'
    });

    // Review section and items stagger
    gsap.from('.review-section h2', {
        opacity: 0,
        y: 20,
        duration: 0.4,
        delay: 0.5,
        ease: 'power2.out'
    });

    gsap.from('.review-item', {
        opacity: 0,
        y: 28,
        stagger: 0.035,
        duration: 0.35,
        delay: 0.55,
        ease: 'power2.out'
    });
}

// Function to Download Result PDF
function downloadResultPDF() {
    const btn = document.getElementById('download-pdf-btn');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<span>⏳</span> PDF तयार होत आहे... Please wait...`;
    }

    const percentage = lastCompletedReview.total > 0 ? Math.round((lastCompletedReview.score / lastCompletedReview.total) * 100) : 0;
    const passed = percentage >= PASSING_PERCENTAGE;
    const score = lastCompletedReview.score;
    const total = lastCompletedReview.total;
    const modTitleMr = getActiveTestDisplayTitle();
    const partSuffix = getActiveTestPartSuffix();
    const optLetters = ['A', 'B', 'C', 'D'];
    const now = new Date();
    const formattedDate = now.toLocaleDateString('en-GB') + ' ' + now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });

    // Generate questions rows for PDF
    let questionsRowsHtml = '';
    currentQuestions.forEach((q, i) => {
        const userChoiceIndex = userAnswers[i];
        const correctLetter = (q.answer_letter || 'A').trim().toUpperCase();
        const correctIndex = optLetters.indexOf(correctLetter);
        const isAnswered = (userChoiceIndex !== undefined && userChoiceIndex >= 0);
        const isCorrect = (isAnswered && userChoiceIndex === correctIndex);

        let userChoiceText = 'उत्तर दिले नाही (Not Answered)';
        if (isAnswered) {
            const letter = optLetters[userChoiceIndex];
            const rawOptEn = q.options[userChoiceIndex] || '';
            const rawOptMr = (q.options_mr && q.options_mr[userChoiceIndex]) ? q.options_mr[userChoiceIndex] : rawOptEn;
            const optEn = escapeHtml(rawOptEn);
            const optMr = escapeHtml(rawOptMr);
            if (displayLanguage === 'mr') {
                userChoiceText = `[${letter}] ${optMr}`;
            } else if (displayLanguage === 'en') {
                userChoiceText = `[${letter}] ${optEn}`;
            } else {
                userChoiceText = optMr === optEn ? `[${letter}] ${optMr}` : `[${letter}] ${optMr} (${optEn})`;
            }
        }

        const rawCorrectEn = q.options[correctIndex] || q.answer || '';
        const rawCorrectMr = (q.options_mr && q.options_mr[correctIndex]) ? q.options_mr[correctIndex] : (q.answer_mr || rawCorrectEn);
        const correctOptEn = escapeHtml(rawCorrectEn);
        const correctOptMr = escapeHtml(rawCorrectMr);
        let correctText = '';
        if (displayLanguage === 'mr') {
            correctText = `[${correctLetter}] ${correctOptMr}`;
        } else if (displayLanguage === 'en') {
            correctText = `[${correctLetter}] ${correctOptEn}`;
        } else {
            correctText = correctOptMr === correctOptEn ? `[${correctLetter}] ${correctOptMr}` : `[${correctLetter}] ${correctOptMr} (${correctOptEn})`;
        }

        const qMr = escapeHtml(q.question_mr || q.question);
        const qEn = escapeHtml(q.question || '');

        questionsRowsHtml += `
            <div style="border: 1px solid #cbd5e1; border-left: 5px solid ${isCorrect ? '#16a34a' : '#dc2626'}; border-radius: 6px; padding: 10px 14px; margin-bottom: 10px; background: #ffffff; page-break-inside: avoid; break-inside: avoid;">
                <div style="font-weight: 700; font-size: 13px; color: #0f172a; margin-bottom: 2px; line-height: 1.35;">
                    ${i + 1}. ${qMr}
                </div>
                <div style="font-size: 11px; color: #64748b; margin-bottom: 6px; font-style: italic; line-height: 1.3;">
                    ${qEn}
                </div>
                <div style="font-size: 12px; display: flex; flex-direction: column; gap: 3px;">
                    <div style="color: ${isCorrect ? '#16a34a' : '#dc2626'}; font-weight: 600;">
                        ${isCorrect ? '✅' : '❌'} तुमचे उत्तर (Your Answer): <span style="font-weight: 700;">${userChoiceText}</span>
                    </div>
                    <div style="color: #16a34a; font-weight: 600;">
                        🎯 अचूक उत्तर (Correct Answer): <span style="font-weight: 700;">${correctText}</span>
                    </div>
                </div>
            </div>
        `;
    });

    // Create a printable container specifically formatted for A4 PDF
    const pdfContainer = document.createElement('div');
    pdfContainer.id = 'pdf-render-wrapper';
    pdfContainer.style.width = '750px';
    pdfContainer.style.margin = '0 auto';
    pdfContainer.style.padding = '15px 20px';
    pdfContainer.style.backgroundColor = '#ffffff';
    pdfContainer.style.color = '#0f172a';
    pdfContainer.style.fontFamily = "'Mukta', 'Noto Sans Devanagari', 'Segoe UI', Arial, sans-serif";
    pdfContainer.style.lineHeight = '1.4';
    pdfContainer.style.boxSizing = 'border-box';

    pdfContainer.innerHTML = `
        <!-- Topside Section: Header + Details Table + Result Box -->
        <div style="page-break-inside: avoid; break-inside: avoid; margin-bottom: 15px;">
            <div style="text-align: center; border-bottom: 2px solid #1e3a8a; padding-bottom: 8px; margin-bottom: 12px;">
                <div style="font-size: 20px; font-weight: 800; color: #1e3a8a; text-transform: uppercase;">
                    ITItest Assessment Result / निकाल पत्रक
                </div>
                <div style="font-size: 13px; font-weight: 600; color: #475569; margin-top: 2px;">
                    ${escapeHtml((TRADE_CONFIGS[currentTrade] || TRADE_CONFIGS.copa).labelEn)} — ${(TRADE_CONFIGS[currentTrade] || TRADE_CONFIGS.copa).labelMr}
                </div>
            </div>

            <table style="width: 100%; border-collapse: collapse; margin-bottom: 12px; font-size: 12px; background: #f8fafc; border: 1px solid #cbd5e1;">
                <tr>
                    <td style="padding: 7px 12px; border: 1px solid #cbd5e1; width: 50%;">
                        <span style="color: #64748b; font-size: 11px;">प्रशिक्षणार्थी नाव (Name):</span><br>
                        <span style="font-size: 14px; font-weight: 700; color: #0f172a;">${escapeHtml(currentTrainee.name || 'प्रशिक्षणार्थी')}</span>
                    </td>
                    <td style="padding: 7px 12px; border: 1px solid #cbd5e1; width: 50%;">
                        <span style="color: #64748b; font-size: 11px;">चाचणी नाव (Test Name):</span><br>
                        <span style="font-size: 13px; font-weight: 700; color: #0f172a;">${escapeHtml(modTitleMr + partSuffix)}</span>
                    </td>
                </tr>
                <tr>
                    <td style="padding: 7px 12px; border: 1px solid #cbd5e1;">
                        <span style="color: #64748b; font-size: 11px;">व्यवसाय / ट्रेड (Trade):</span><br>
                        <span style="font-size: 13px; font-weight: 700; color: #0f172a;">${escapeHtml(currentTrainee.trade || '-')}</span>
                    </td>
                    <td style="padding: 7px 12px; border: 1px solid #cbd5e1;">
                        <span style="color: #64748b; font-size: 11px;">आयटीआय संस्था (ITI):</span><br>
                        <span style="font-size: 13px; font-weight: 700; color: #0f172a;">${escapeHtml(currentTrainee.iti || '-')}</span>
                    </td>
                </tr>
                <tr>
                    <td colspan="2" style="padding: 6px 12px; border: 1px solid #cbd5e1;">
                        <span style="color: #64748b; font-size: 11px;">दिनांक व वेळ (Date & Time):</span> <span style="font-weight: 600;">${formattedDate}</span>
                        &nbsp;|&nbsp;
                        <span style="color: #64748b; font-size: 11px;">नियम भंग (Violations):</span> <span style="font-weight: 700; color: ${violationCount > 0 ? '#dc2626' : '#16a34a'};">${violationCount} / ${MAX_VIOLATIONS}</span>
                    </td>
                </tr>
            </table>

            <!-- Result Table / Box on Topside -->
            <table style="width: 100%; border-collapse: collapse; margin-bottom: 14px; border: 2px solid ${passed ? '#16a34a' : '#dc2626'}; border-radius: 8px; background: ${passed ? '#f0fdf4' : '#fef2f2'};">
                <tr>
                    <td style="text-align: center; padding: 10px 8px; border: 1px solid ${passed ? '#bbf7d0' : '#fecaca'}; width: 25%;">
                        <div style="font-size: 11px; color: #475569; font-weight: 600;">मिळालेले गुण (Obtained)</div>
                        <div style="font-size: 20px; font-weight: 800; color: #0f172a;">${score} / ${total}</div>
                    </td>
                    <td style="text-align: center; padding: 10px 8px; border: 1px solid ${passed ? '#bbf7d0' : '#fecaca'}; width: 25%;">
                        <div style="font-size: 11px; color: #475569; font-weight: 600;">टक्केवारी (Percentage)</div>
                        <div style="font-size: 20px; font-weight: 800; color: #0f172a;">${percentage}%</div>
                    </td>
                    <td style="text-align: center; padding: 10px 8px; border: 1px solid ${passed ? '#bbf7d0' : '#fecaca'}; width: 25%;">
                        <div style="font-size: 11px; color: #475569; font-weight: 600;">किमान उत्तीर्ण (Passing)</div>
                        <div style="font-size: 20px; font-weight: 800; color: #0f172a;">${PASSING_PERCENTAGE}%</div>
                    </td>
                    <td style="text-align: center; padding: 10px 8px; border: 1px solid ${passed ? '#bbf7d0' : '#fecaca'}; width: 25%;">
                        <div style="font-size: 11px; color: #475569; font-weight: 600;">अंतिम निकाल (Result)</div>
                        <div style="font-size: 20px; font-weight: 900; color: ${passed ? '#16a34a' : '#dc2626'};">
                            ${passed ? 'PASS (उत्तीर्ण)' : 'FAIL (अनुत्तीर्ण)'}
                        </div>
                    </td>
                </tr>
            </table>

            <div style="font-size: 13px; font-weight: 800; color: #1e3a8a; border-bottom: 2px solid #cbd5e1; padding-bottom: 4px; text-transform: uppercase;">
                प्रश्नोत्तरे मूल्यमापन (Questions & Detailed Review)
            </div>
        </div>

        <!-- Questions Review List -->
        <div>
            ${questionsRowsHtml}
        </div>

        <!-- Official Bottom Footer -->
        <div style="margin-top: 25px; padding-top: 15px; border-top: 2px solid #0f172a; text-align: center; font-size: 13px; line-height: 1.5; color: #0f172a; page-break-inside: avoid; break-inside: avoid;">
            <div style="font-weight: 800; font-size: 13px; color: #1e3a8a;">- Developed By -</div>
            <div style="font-weight: 800; font-size: 15px; color: #0f172a;">Avinash S. Dongre</div>
            <div style="font-weight: 700; color: #475569;">C.I. COPA</div>
            <div style="font-weight: 800; color: #0f172a;">GITI LOHARA DIST. DHARASHIV.</div>
        </div>
    `;

    // Temporarily hide background app, header & footer so html2canvas renders pdfContainer right at document origin (0, 0)
    const headerEl = document.querySelector('header');
    const footerEl = document.querySelector('footer');
    const originalHeaderDisplay = headerEl ? headerEl.style.display : '';
    const originalMainDisplay = mainContainer ? mainContainer.style.display : '';
    const originalFooterDisplay = footerEl ? footerEl.style.display : '';
    const originalScrollY = window.scrollY;

    if (headerEl) headerEl.style.display = 'none';
    if (mainContainer) mainContainer.style.display = 'none';
    if (footerEl) footerEl.style.display = 'none';
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });

    document.body.appendChild(pdfContainer);

    const cleanCandidateName = (currentTrainee.name || 'Trainee').trim().replace(/[^a-zA-Z0-9_\u0900-\u097F]/g, '_');
    const pdfFilename = `Result_${cleanCandidateName}_${score}_out_of_${total}.pdf`;

    const opt = {
        margin: [8, 8, 8, 8],
        filename: pdfFilename,
        image: { type: 'jpeg', quality: 0.98 },
        html2canvas: {
            backgroundColor: '#ffffff',
            scale: 2,
            scrollY: 0,
            scrollX: 0,
            useCORS: true
        },
        pagebreak: { mode: ['avoid-all', 'css', 'legacy'] },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
    };

    function cleanup() {
        if (pdfContainer.parentNode) {
            pdfContainer.parentNode.removeChild(pdfContainer);
        }
        if (headerEl) headerEl.style.display = originalHeaderDisplay;
        if (mainContainer) mainContainer.style.display = originalMainDisplay;
        if (footerEl) footerEl.style.display = originalFooterDisplay;
        window.scrollTo({ top: originalScrollY, left: 0, behavior: 'instant' });
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = `<span>📥</span> निकाल PDF डाउनलोड करा (Download PDF)`;
        }
    }

    if (window.html2pdf) {
        html2pdf().set(opt).from(pdfContainer).save().then(() => {
            cleanup();
        }).catch(err => {
            console.error('PDF export error:', err);
            cleanup();
            window.print();
        });
    } else {
        cleanup();
        window.print();
    }
}


// ==========================================
// Attempt Limits & Local History Storage
// ==========================================
function getTestId(moduleKey, partIndex = 0, mode = currentTestMode) {
    if (mode === 'group') {
        return `${currentTrade}::group::${currentGroupModules.length}::${currentGroupModules.join('|')}`;
    }
    return `${currentTrade}::${mode}::${moduleKey}::part_${partIndex}`;
}

function loadAttemptsMap() {
    try {
        const raw = localStorage.getItem(ATTEMPTS_STORAGE_KEY);
        return raw ? JSON.parse(raw) : {};
    } catch (e) {
        return {};
    }
}

function saveAttemptsMap(map) {
    try {
        localStorage.setItem(ATTEMPTS_STORAGE_KEY, JSON.stringify(map));
    } catch (e) {
        console.warn('Could not persist attempts map:', e);
    }
}

function getAttemptsCount(moduleKey, partIndex = 0, mode = currentTestMode) {
    const map = loadAttemptsMap();
    return Number(map[getTestId(moduleKey, partIndex, mode)] || 0);
}

function recordAttemptStart(moduleKey, partIndex = 0, mode = currentTestMode) {
    const map = loadAttemptsMap();
    const id = getTestId(moduleKey, partIndex, mode);
    map[id] = Number(map[id] || 0) + 1;
    saveAttemptsMap(map);
}

function loadHistoryList() {
    try {
        const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        return [];
    }
}

function saveHistoryRecord(record) {
    const list = loadHistoryList();
    list.unshift(record);
    try {
        localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(list.slice(0, 100)));
    } catch (e) {
        console.warn('Could not persist result history:', e);
    }
}

// ==========================================
// Non-blocking Toast & Confirmation Modals
// ==========================================
function showExamToast(message) {
    const toast = document.getElementById('exam-toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.remove('hidden');
    if (examToastTimer) clearTimeout(examToastTimer);
    examToastTimer = setTimeout(() => {
        toast.classList.add('hidden');
    }, 2400);
}

function openConfirmModal({
    icon = '⚠️',
    title = 'खात्री करा / Confirm',
    subtitle = '',
    bodyHtml = '',
    okText = 'पुष्टी करा (Confirm)',
    cancelText = 'रद्द करा (Cancel)',
    showCancel = true,
    onConfirm = null
}) {
    const overlay = document.getElementById('exam-confirm-overlay');
    const iconEl = document.getElementById('confirm-modal-icon');
    const titleEl = document.getElementById('confirm-modal-title');
    const subtitleEl = document.getElementById('confirm-modal-subtitle');
    const bodyEl = document.getElementById('confirm-modal-body');
    const okBtn = document.getElementById('confirm-ok-btn');
    const cancelBtn = document.getElementById('confirm-cancel-btn');

    if (!overlay) return;
    isConfirmModalOpen = true;

    if (iconEl) iconEl.textContent = icon;
    if (titleEl) titleEl.textContent = title;
    if (subtitleEl) subtitleEl.textContent = subtitle;
    if (bodyEl) bodyEl.innerHTML = bodyHtml;

    if (cancelBtn) {
        cancelBtn.style.display = showCancel ? '' : 'none';
        cancelBtn.textContent = cancelText;
        cancelBtn.onclick = closeConfirmModal;
    }

    if (okBtn) {
        okBtn.textContent = okText;
        okBtn.onclick = () => {
            if (onConfirm) {
                const keepOpen = onConfirm() === false;
                if (keepOpen) return;
            }
            closeConfirmModal();
        };
    }

    overlay.classList.remove('hidden');
}

function closeConfirmModal() {
    const overlay = document.getElementById('exam-confirm-overlay');
    if (overlay) overlay.classList.add('hidden');
    isConfirmModalOpen = false;
}

function requestSubmitConfirmation() {
    const total = currentQuestions.length;
    const answered = Object.keys(userAnswers).length;
    const unanswered = total - answered;

    const warningNote = unanswered > 0
        ? `<p style="color:#fbbf24; margin-top:0.75rem; font-weight:600;">⚠️ तुम्ही अद्याप ${unanswered} प्रश्नांची उत्तरे दिलेली नाहीत. (${unanswered} question(s) unanswered.)</p>`
        : `<p style="color:#4ade80; margin-top:0.75rem; font-weight:600;">✅ तुम्ही सर्व प्रश्नांची उत्तरे दिली आहेत. (All questions answered.)</p>`;

    openConfirmModal({
        icon: '📝',
        title: 'चाचणी सबमिट करायची का? / Submit Test?',
        subtitle: 'सबमिट केल्यानंतर उत्तरे बदलता येणार नाहीत.',
        bodyHtml: `
            <div class="confirm-stat-grid">
                <div class="confirm-stat-item">
                    <div class="confirm-stat-num">${total}</div>
                    <div class="confirm-stat-lbl">एकूण (Total)</div>
                </div>
                <div class="confirm-stat-item">
                    <div class="confirm-stat-num" style="color:#4ade80;">${answered}</div>
                    <div class="confirm-stat-lbl">सोडवलेले (Answered)</div>
                </div>
                <div class="confirm-stat-item">
                    <div class="confirm-stat-num" style="color:${unanswered > 0 ? '#fbbf24' : '#94a3b8'};">${unanswered}</div>
                    <div class="confirm-stat-lbl">बाकी (Unanswered)</div>
                </div>
            </div>
            ${warningNote}
        `,
        okText: 'होय, सबमिट करा (Submit)',
        cancelText: 'परत जा (Review)',
        onConfirm: () => {
            submitTest(null);
        }
    });
}

function requestExitConfirmation() {
    openConfirmModal({
        icon: '🚪',
        title: 'चाचणीतून बाहेर पडायचे का? / Exit Test?',
        subtitle: 'कृपया खात्री करा (Please Confirm)',
        bodyHtml: `
            <p>तुम्ही चाचणी अर्धवट सोडून बाहेर पडत आहात. तुमची सर्व उत्तरे पुसली जातील. तुम्ही ही सराव चाचणी कधीही पुन्हा देऊ शकता.</p>
            <p style="margin-top:0.5rem; color:var(--text-muted); font-size:0.88rem;">Exiting now will discard your current progress. You can retake this practice test anytime.</p>
        `,
        okText: 'होय, बाहेर पडा (Confirm Exit)',
        cancelText: 'चाचणी सुरू ठेवा (Stay)',
        onConfirm: () => {
            exitTestToModules();
        }
    });
}

// ==========================================
// Local Attempt History & Instructor Reset
// ==========================================
function openHistoryModal() {
    if (currentView === 'test') {
        showExamToast('🚫 चाचणी दरम्यान निकाल इतिहास पाहता येत नाही (History disabled during active test)');
        return;
    }
    const overlay = document.getElementById('history-modal-overlay');
    const container = document.getElementById('history-list-container');
    if (!overlay || !container) return;

    const history = loadHistoryList();
    if (history.length === 0) {
        container.innerHTML = `<div style="text-align:center; padding:1.75rem 1rem; color:var(--text-muted);">अद्याप कोणतीही पूर्ण झालेली चाचणी नोंदवलेली नाही.<br><span style="font-size:0.85rem;">No completed exam attempts recorded yet.</span></div>`;
    } else {
        container.innerHTML = history.map((item) => {
            const tKey = item.tradeCategory || 'es';
            const metaForTrade = (tradeDataCache[tKey] && tradeDataCache[tKey].meta) || modulesMeta;
            const tradeLabel = tKey === 'copa' ? 'COPA' : 'ES';
            let modTitle = '';
            if (item.testMode === 'group') {
                modTitle = item.groupTitleMr || `गट परीक्षा (${(item.groupModules && item.groupModules.length) || 0} प्रकरणे / Group Test)`;
            } else {
                const modMr = (metaForTrade[item.moduleKey] && metaForTrade[item.moduleKey].name_mr) || item.moduleKey;
                const partText = item.testMode === 'chapter'
                    ? ' (Chapter Exam)'
                    : (item.partIndex > 0 ? ` (Part ${item.partIndex + 1})` : '');
                modTitle = modMr + partText;
            }
            const dateStr = item.timestamp ? new Date(item.timestamp).toLocaleString('en-IN') : '-';
            const reasonNote = item.autoSubmitReason === 'violations'
                ? ' • 🚨 Auto-submitted (Violations)'
                : (item.autoSubmitReason === 'timeout' ? ' • ⏰ Auto-submitted (Timeout)' : '');

            return `
                <div class="history-item ${item.passed ? 'pass-item' : 'fail-item'}">
                    <div class="history-item-top">
                        <div class="history-item-title">[${tradeLabel}] ${escapeHtml(modTitle)}</div>
                        <span class="${item.passed ? 'result-badge-pass' : 'result-badge-fail'}" style="font-size:0.78rem; padding:0.15rem 0.55rem;">
                            ${item.passed ? 'PASS' : 'FAIL'} (${item.percentage}%)
                        </span>
                    </div>
                    <div class="history-item-meta">
                        👤 ${escapeHtml(item.traineeName || '-')} | ⚙️ ${escapeHtml(item.trade || '-')} | 🏛️ ${escapeHtml(item.iti || '-')}<br>
                        🎯 गुण: <strong>${item.score}/${item.total}</strong> | ⚠️ नियम भंग: <strong>${item.violations || 0}/${MAX_VIOLATIONS}</strong> | 🕒 ${escapeHtml(dateStr)}${reasonNote}
                    </div>
                </div>
            `;
        }).join('');
    }

    overlay.classList.remove('hidden');
}

function closeHistoryModal() {
    const overlay = document.getElementById('history-modal-overlay');
    if (overlay) overlay.classList.add('hidden');
}

function syncVersionBadges() {
    const footerBadge = document.getElementById('footer-version-badge');
    if (footerBadge) footerBadge.textContent = `App Version v${APP_VERSION}`;
}

function promptInstructorReset() {
    openConfirmModal({
        icon: '🔐',
        title: 'प्रशिक्षक रीसेट / Instructor Reset',
        subtitle: 'सर्व सराव नोंदी व स्थानिक निकाल पुसण्यासाठी PIN टाका.',
        bodyHtml: `
            <p style="margin-bottom:0.65rem;">स्थानिक डिव्हाइसवरील सराव प्रयत्न नोंदी आणि निकाल इतिहास रीसेट करण्यासाठी प्रशिक्षक PIN प्रविष्ट करा:</p>
            <input type="password" id="instructor-pin-input" placeholder="Enter Instructor PIN" autocomplete="off"
                style="width:100%; padding:0.7rem 0.9rem; border-radius:0.75rem; border:1px solid var(--border); background:rgba(15,23,42,0.8); color:#fff; font-size:1rem;">
            <p id="instructor-pin-error" style="color:#f87171; font-size:0.85rem; margin-top:0.45rem; display:none;">चुकीचा PIN! कृपया पुन्हा प्रयत्न करा. (Incorrect PIN.)</p>
        `,
        okText: 'रीसेट करा (Reset History)',
        cancelText: 'रद्द करा (Cancel)',
        onConfirm: () => {
            const input = document.getElementById('instructor-pin-input');
            const errEl = document.getElementById('instructor-pin-error');
            const entered = input ? input.value.trim() : '';
            if (entered !== INSTRUCTOR_RESET_PIN) {
                if (errEl) errEl.style.display = 'block';
                return false;
            }
            localStorage.removeItem(ATTEMPTS_STORAGE_KEY);
            localStorage.removeItem(HISTORY_STORAGE_KEY);
            closeHistoryModal();
            renderModules();
            showExamToast('✅ सर्व सराव नोंदी व निकाल इतिहास रीसेट केले आहेत (History reset).');
            return true;
        }
    });
}

// ==========================================
// Fullscreen, Proctoring & Input Restrictions
// ==========================================
function isFullscreenActive() {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement || document.msFullscreenElement);
}

function requestAppFullscreen() {
    const el = document.documentElement;
    try {
        if (el.requestFullscreen) {
            const p = el.requestFullscreen();
            if (p && typeof p.then === 'function') {
                p.then(() => { fullscreenWasActive = true; }).catch(() => {});
            }
        } else if (el.webkitRequestFullscreen) {
            el.webkitRequestFullscreen();
            fullscreenWasActive = true;
        } else if (el.msRequestFullscreen) {
            el.msRequestFullscreen();
            fullscreenWasActive = true;
        }
    } catch (e) {
        // Ignore if browser blocks or doesn't support fullscreen
    }
}

function exitAppFullscreen() {
    try {
        if (isFullscreenActive()) {
            if (document.exitFullscreen) {
                document.exitFullscreen().catch(() => {});
            } else if (document.webkitExitFullscreen) {
                document.webkitExitFullscreen();
            } else if (document.msExitFullscreen) {
                document.msExitFullscreen();
            }
        }
    } catch (e) {
        // Ignore
    }
    fullscreenWasActive = false;
}

function enableExamSecurity() {
    document.body.classList.add('exam-lock-active');
    proctoringArmed = false;
    isWarningModalOpen = false;
    lastViolationAt = 0;
    if (proctorArmTimer) clearTimeout(proctorArmTimer);
    proctorArmTimer = setTimeout(() => {
        if (currentView === 'test' && !isTestTransitioning) {
            proctoringArmed = true;
            if (isFullscreenActive()) fullscreenWasActive = true;
        }
    }, 500);
    updateViolationBadge();
}

function disableExamSecurity() {
    document.body.classList.remove('exam-lock-active');
    proctoringArmed = false;
    if (proctorArmTimer) {
        clearTimeout(proctorArmTimer);
        proctorArmTimer = null;
    }
}

function updateViolationBadge() {
    const badge = document.getElementById('violation-counter');
    if (!badge) return;
    badge.textContent = `⚠️ ${violationCount} / ${MAX_VIOLATIONS}`;
    badge.classList.toggle('has-warning', violationCount === 1);
    badge.classList.toggle('has-danger', violationCount >= 2);
}

function closeProctorWarningModal() {
    const overlay = document.getElementById('proctor-warning-overlay');
    if (overlay) overlay.classList.add('hidden');
    isWarningModalOpen = false;
}

function resumeProctoredTest() {
    closeProctorWarningModal();
    requestAppFullscreen();
    lastViolationAt = Date.now();
}

function recordViolation(reasonMr, reasonEn) {
    if (currentView !== 'test' || !proctoringArmed || isTestTransitioning || isWarningModalOpen) {
        return;
    }

    const now = Date.now();
    if (now - lastViolationAt < 800) {
        return; // Debounce simultaneous blur + visibilitychange + fullscreenchange
    }
    lastViolationAt = now;

    violationCount++;
    violationLog.push({ reasonMr, reasonEn, time: new Date().toISOString() });
    updateViolationBadge();

    if (violationCount >= MAX_VIOLATIONS) {
        submitTest('violations');
        return;
    }

    if (isConfirmModalOpen) {
        closeConfirmModal();
    }

    const remaining = MAX_VIOLATIONS - violationCount;
    const overlay = document.getElementById('proctor-warning-overlay');
    const strikeBadge = document.getElementById('proctor-strike-badge');
    const bodyEl = document.getElementById('proctor-warning-body');

    if (strikeBadge) {
        strikeBadge.textContent = `चेतावणी ${violationCount} / ${MAX_VIOLATIONS} (Remaining: ${remaining})`;
    }
    if (bodyEl) {
        bodyEl.innerHTML = `
            <p style="font-weight:700; color:#fca5a5;">${escapeHtml(reasonMr)}</p>
            <p style="font-size:0.88rem; color:var(--text-muted); margin-top:0.25rem;">${escapeHtml(reasonEn)}</p>
            <p style="margin-top:0.75rem;">पुढील <strong>${remaining}</strong> वेळा नियम भंग झाल्यास तुमची चाचणी आपोआप सबमिट होईल. (After ${MAX_VIOLATIONS} total violations, your test will auto-submit.)</p>
        `;
    }
    if (overlay) {
        isWarningModalOpen = true;
        overlay.classList.remove('hidden');
    }
}

// Visibility, Blur & Fullscreen Proctoring Listeners
document.addEventListener('visibilitychange', () => {
    if (document.hidden && currentView === 'test') {
        recordViolation(
            'तुम्ही परीक्षेचा टॅब बदलला किंवा स्क्रीन लपवली.',
            'Tab switch or hidden browser window detected.'
        );
    }
});

window.addEventListener('blur', () => {
    if (currentView === 'test') {
        recordViolation(
            'परीक्षा विंडोमधून लक्ष बाहेर गेले (Window Blur).',
            'Browser window lost focus during active test.'
        );
    }
});

function handleFullscreenChange() {
    if (isFullscreenActive()) {
        fullscreenWasActive = true;
        return;
    }
    if (currentView === 'test' && fullscreenWasActive) {
        fullscreenWasActive = false;
        recordViolation(
            'तुम्ही फुलस्क्रीन मोडमधून बाहेर पडलात.',
            'Exited fullscreen mode during active test.'
        );
    }
}

document.addEventListener('fullscreenchange', handleFullscreenChange);
document.addEventListener('webkitfullscreenchange', handleFullscreenChange);

// Right-Click, Copy/Paste & DevTools Locks (Active Test Only)
document.addEventListener('contextmenu', (e) => {
    if (currentView === 'test') {
        e.preventDefault();
        showExamToast('🚫 चाचणी दरम्यान राईट-क्लिक बंद आहे (Right-click disabled during test)');
    }
});

['copy', 'cut', 'paste', 'selectstart', 'dragstart'].forEach((evtName) => {
    document.addEventListener(evtName, (e) => {
        if (currentView === 'test') {
            e.preventDefault();
            if (evtName === 'copy' || evtName === 'cut' || evtName === 'paste') {
                showExamToast('🚫 चाचणी दरम्यान कॉपी/पेस्ट बंद आहे (Copy/Paste disabled during test)');
            }
        }
    });
});

document.addEventListener('keydown', (e) => {
    if (currentView !== 'test') return;

    const key = (e.key || '').toLowerCase();
    const ctrlOrCmd = e.ctrlKey || e.metaKey;

    const isDevToolsShortcut =
        e.key === 'F12' ||
        (ctrlOrCmd && e.shiftKey && ['i', 'j', 'c', 'k'].includes(key)) ||
        (ctrlOrCmd && ['u', 's', 'p', 'c', 'x', 'v', 'a'].includes(key)) ||
        e.key === 'PrintScreen';

    if (isDevToolsShortcut) {
        e.preventDefault();
        e.stopPropagation();
        showExamToast('🚫 चाचणी दरम्यान हा शॉर्टकट बंद आहे (Shortcut disabled during test)');
    }
}, true);

window.addEventListener('beforeunload', (e) => {
    if (currentView === 'test' && !isTestTransitioning) {
        e.preventDefault();
        e.returnValue = '';
    }
});

// Expose new handlers globally for inline HTML onclick
window.setTrade = setTrade;
window.setTestMode = setTestMode;
window.toggleSelectAllGroupTests = toggleSelectAllGroupTests;
window.toggleGroupModuleSelection = toggleGroupModuleSelection;
window.startGroupTest = startGroupTest;
window.requestSubmitConfirmation = requestSubmitConfirmation;
window.requestExitConfirmation = requestExitConfirmation;
window.resumeProctoredTest = resumeProctoredTest;
window.openHistoryModal = openHistoryModal;
window.closeHistoryModal = closeHistoryModal;
window.promptInstructorReset = promptInstructorReset;

function scrollToTop() {
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function updateScrollTopButton() {
    const btn = document.getElementById('scroll-top-btn');
    if (!btn) return;
    btn.classList.toggle('hidden', window.scrollY < 280);
}

window.addEventListener('scroll', updateScrollTopButton, { passive: true });
window.scrollToTop = scrollToTop;

function retakeTest() {
    if (!currentModuleKey && currentTestModeSnapshot !== 'group') return;
    requestAppFullscreen();
    startTest(currentModuleKey, currentPartIndex, currentTestModeSnapshot, currentGroupModules);
}
window.retakeTest = retakeTest;
