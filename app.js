/**
 * ============================================================================
 * Frontend Logic: ระบบค้นหาและติดตามหญิงตั้งครรภ์เชิงรุก (ANC Proactive Tracking)
 * โรงพยาบาลโนนศิลา จังหวัดขอนแก่น
 * ============================================================================
 */

// ----------------------------------------------------------------------------
// 1. การตั้งค่าการเชื่อมต่อ (CONFIGURATION)
// ----------------------------------------------------------------------------
const APP_CONFIG = {
  // [จุดที่ต้องใส่] 1. LIFF ID ที่ได้จาก LINE Developers Console
  LIFF_ID: '2012693742-Bcl4OHtr',

  // [จุดที่ต้องใส่] 2. Web App URL ที่ได้จากการ Deploy Google Apps Script (ลงท้ายด้วย /exec)
  GAS_WEB_APP_URL: 'https://script.google.com/macros/s/AKfycbxyiDFPrvD_uOPwVTm6y0Pi-Hc7XnAWGUkEUYtWLrvYIPds5dQnjTfA32aLt7pXrbKWgg/exec'
};

const STATE = {
  role: 'pregnant', // 'vhv' | 'pregnant' | 'nurse'
  userId: 'GUEST-' + Math.random().toString(36).substring(2, 8).toUpperCase(),
  displayName: 'ผู้ใช้งานทั่วไป',
  isLiffLoggedIn: false,
  isDemoMode: false,
  pdpaAccepted: false,
  nursePin: '',
  nurseAuthorized: false,
  staffScope: null,
  nurseTab: 'dashboard', // 'dashboard' | 'registry' | 'proactive' | 'postpartum'
  nurseCasesCache: [],
  regPatients: [],
  regFiltered: [],
  regRenderLimit: 40,
  regQuickFilter: 'ALL',
  regCurrentPatient: null,
  regLoaded: false,
  ppCases: [],
  ppFilter: 'ALL',
  ppLoaded: false,
  vhvPpCases: [],
  pendingProactiveTransfer: null
};

let toastTimer = null;
let regMonthlyChartInstance = null;

// ----------------------------------------------------------------------------
// 2. INITIALIZATION & LIFF SETUP
// ----------------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', async () => {
  // อ่านพารามิเตอร์ ?role=vhv | pregnant | nurse และ ?demo=1 จาก URL
  const urlParams = new URLSearchParams(window.location.search);
  const isDemoParam = urlParams.get('demo') === '1';

  STATE.isDemoMode =
    isDemoParam ||
    !APP_CONFIG.GAS_WEB_APP_URL ||
    APP_CONFIG.GAS_WEB_APP_URL === 'YOUR_GAS_WEB_APP_URL_HERE';

  if (STATE.isDemoMode) {
    STATE.userId = 'DEMO-USER-001';
    STATE.displayName = 'ผู้ทดลองใช้งาน (Demo)';
    document.getElementById('demo-banner').classList.remove('hidden');
  }

  const paramRole = urlParams.get('role');
  if (['vhv', 'pregnant', 'nurse'].includes(paramRole)) {
    STATE.role = paramRole;
  }

  // แยกสิทธิ์การใช้งาน: ซ่อนตัวสลับบทบาทเมื่อเปิดใช้งานจริง (แสดงเฉพาะ localhost หรือ ?demo=1)
  const isTestEnv =
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1' ||
    isDemoParam;

  const roleSwitcher = document.getElementById('role-switcher');
  const roleBadge = document.getElementById('role-badge');
  roleSwitcher.value = STATE.role;

  if (isTestEnv) {
    roleSwitcher.classList.remove('hidden');
    roleBadge.classList.add('hidden');
  } else {
    roleSwitcher.classList.add('hidden');
    roleBadge.classList.remove('hidden');
  }

  await initLiff();
  bindEvents();

  // ตรวจสอบว่าเคยกดยอมรับ PDPA ใน Session นี้แล้วหรือไม่ (หลีกเลี่ยงการโหลดข้อมูลก่อนยินยอม)
  try {
    if (sessionStorage.getItem('ANC_PDPA_ACCEPTED_' + STATE.userId) === '1') {
      STATE.pdpaAccepted = true;
      document.getElementById('pdpa-gate').classList.add('hidden');
    }
  } catch (e) {}

  switchRoleView(STATE.role);
});

async function initLiff() {
  const userInfoEl = document.getElementById('header-user-info');
  const closeBtn = document.getElementById('liff-close-btn');

  if (STATE.isDemoMode) {
    userInfoEl.textContent = 'โหมดทดลองใช้งาน (ข้อมูลจำลอง)';
    return;
  }

  if (!APP_CONFIG.LIFF_ID || APP_CONFIG.LIFF_ID === 'YOUR_LIFF_ID_HERE' || typeof liff === 'undefined') {
    userInfoEl.textContent = `โหมดทดสอบ (${STATE.displayName})`;
    return;
  }

  try {
    await liff.init({ liffId: APP_CONFIG.LIFF_ID });

    if (liff.isInClient() && closeBtn) {
      closeBtn.classList.remove('hidden');
      closeBtn.addEventListener('click', () => liff.closeWindow());
    }

    if (!liff.isLoggedIn()) {
      // บังคับล็อกอิน LINE อัตโนมัติทุกครั้งเมื่อเปิดแอป เพื่อให้ได้ userId และ displayName จริง
      userInfoEl.textContent = 'กำลังเข้าสู่ระบบ LINE...';
      liff.login({ redirectUri: window.location.href });
      return;
    }

    const profile = await liff.getProfile();
    STATE.userId = profile.userId;
    STATE.displayName = profile.displayName;
    STATE.isLiffLoggedIn = true;
    userInfoEl.textContent = `สวัสดี, ${STATE.displayName}`;
  } catch (err) {
    console.warn('LIFF Init Warning:', err);
    userInfoEl.textContent = `โหมดเบราว์เซอร์ (${STATE.displayName})`;
  }
}

/**
 * ส่งข้อความเข้าห้องแชท LINE ทันทีผ่าน LIFF (ต้องเปิดใน LINE และมี scope chat_message.write)
 */
async function sendLiffChatMessage(text) {
  try {
    if (typeof liff !== 'undefined' && liff.isInClient()) {
      await liff.sendMessages([{ type: 'text', text }]);
    }
  } catch (err) {
    console.info('LIFF sendMessages skipped:', err.message);
  }
}

// ----------------------------------------------------------------------------
// 3. EVENT LISTENERS
// ----------------------------------------------------------------------------
function bindEvents() {
  // PDPA Gate
  const pdpaCheck = document.getElementById('pdpa-checkbox');
  const pdpaBtn = document.getElementById('pdpa-accept-btn');
  pdpaCheck.addEventListener('change', () => {
    if (pdpaCheck.checked) {
      pdpaBtn.disabled = false;
      pdpaBtn.className = 'w-full min-h-[50px] rounded-xl font-display font-bold text-lg text-white bg-gradient-to-r from-medical-600 to-softgreen-600 hover:opacity-95 cursor-pointer transition shadow-md';
    } else {
      pdpaBtn.disabled = true;
      pdpaBtn.className = 'w-full min-h-[50px] rounded-xl font-display font-bold text-lg text-white bg-slate-400 cursor-not-allowed transition shadow-sm';
    }
  });

  pdpaBtn.addEventListener('click', handleAcceptPDPA);

  // Role Switcher & Demo Banner Quick Switch Buttons
  document.getElementById('role-switcher').addEventListener('change', (e) => {
    switchRoleView(e.target.value);
  });
  document.querySelectorAll('.demo-role-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetRole = btn.getAttribute('data-demo-role');
      document.getElementById('role-switcher').value = targetRole;
      switchRoleView(targetRole);
    });
  });

  // VHV Tabs
  document.querySelectorAll('.vhv-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.getAttribute('data-vhv-tab');
      switchVhvTab(tab);
    });
  });

  // VHV Real-time LMP Calculator
  document.getElementById('vhv-lmp').addEventListener('change', (e) => {
    if (!e.target.value) return;
    const ga = calculateGestationalAge(e.target.value);
    document.getElementById('vhv-ga-preview').classList.remove('hidden');
    document.getElementById('vhv-ga-preview').classList.add('grid');
    document.getElementById('vhv-ga-text').textContent = `${ga.weeks} สัปดาห์ ${ga.days} วัน`;
    document.getElementById('vhv-deadline-text').textContent = formatThaiDate(ga.deadline12W);
  });

  // VHV Form Submit, HN Lookup & Refresh
  document.getElementById('vhv-screen-form').addEventListener('submit', handleVhvSubmit);
  document.getElementById('vhv-refresh-btn').addEventListener('click', loadVhvCases);
  document.getElementById('vhv-hn-btn').addEventListener('click', () => lookupAndFillByHN('vhv'));
  document.getElementById('preg-hn-btn').addEventListener('click', () => lookupAndFillByHN('pregnant'));

  // Pregnant Real-time LMP Calculator
  document.getElementById('preg-lmp').addEventListener('change', (e) => {
    if (!e.target.value) return;
    const ga = calculateGestationalAge(e.target.value);
    document.getElementById('preg-result-box').classList.remove('hidden');
    document.getElementById('preg-ga-text').textContent = `${ga.weeks} สัปดาห์ ${ga.days} วัน`;
    document.getElementById('preg-deadline-text').textContent = formatThaiDate(ga.deadline12W);
    document.getElementById('preg-edc-text').textContent = formatThaiDate(ga.edc);
    document.getElementById('preg-weekly-advice').textContent = getWeeklyAdvice(ga.weeks);
  });

  // Pregnant Tabs & Learning Module
  document.querySelectorAll('.preg-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => switchPregTab(btn.getAttribute('data-preg-tab')));
  });
  document.querySelectorAll('.learn-step-btn').forEach(btn => {
    btn.addEventListener('click', () => switchLearnStep(btn.getAttribute('data-learn-step')));
  });

  // Pregnant Link LINE & Fast Track Form
  document.getElementById('preg-link-form').addEventListener('submit', handleLinkPatientLine);
  document.getElementById('preg-fasttrack-form').addEventListener('submit', handlePregnantBooking);
  document.getElementById('preg-place').addEventListener('change', toggleAppointmentDateInput);
  initFridayAppointmentOptions();
  toggleAppointmentDateInput();

  // Nurse Dashboard Filter, Refresh, Export & Confirm Modal
  document.getElementById('nurse-filter').addEventListener('change', renderNurseCases);
  document.getElementById('nurse-refresh-btn').addEventListener('click', loadNurseCases);
  document.getElementById('nurse-export-btn').addEventListener('click', exportNurseResearchCSV);
  document.getElementById('close-anc-modal').addEventListener('click', closeAncModal);
  document.getElementById('cancel-anc-modal').addEventListener('click', closeAncModal);
  document.getElementById('confirm-anc-form').addEventListener('submit', handleConfirmFirstAnc);

  // Unified Nurse 3-Tab & ANC 8-Visit Registry Events
  bindNurseUnifiedEvents();
}

// ----------------------------------------------------------------------------
// 4. VIEW & NAVIGATION HELPERS
// ----------------------------------------------------------------------------
function switchRoleView(role) {
  stopLessonSpeech();
  STATE.role = role;
  const roleLabels = {
    vhv: '👩‍⚕️ อสม. (VHV)',
    pregnant: '🤰 หญิงตั้งครรภ์',
    nurse: '🩺 พยาบาล ANC'
  };
  const badge = document.getElementById('role-badge');
  if (badge) badge.textContent = roleLabels[role] || role;

  document.querySelectorAll('.demo-role-btn').forEach(btn => {
    const active = btn.getAttribute('data-demo-role') === role;
    btn.className = active
      ? 'demo-role-btn min-h-[40px] px-2 rounded-xl text-xs sm:text-sm font-display font-bold border transition bg-medical-600 text-white border-medical-600 shadow-sm'
      : 'demo-role-btn min-h-[40px] px-2 rounded-xl text-xs sm:text-sm font-display font-bold border transition bg-white text-slate-700 border-slate-200 hover:bg-medical-50';
  });

  document.getElementById('view-vhv').classList.toggle('hidden', role !== 'vhv');
  document.getElementById('view-pregnant').classList.toggle('hidden', role !== 'pregnant');
  document.getElementById('view-nurse').classList.toggle('hidden', role !== 'nurse');

  // ขยายความกว้างหน้าจอให้เหมาะกับตารางและแดชบอร์ดพยาบาลบน Desktop
  const mainContainer = document.getElementById('main-container');
  if (mainContainer) {
    mainContainer.classList.toggle('max-w-5xl', role === 'nurse');
    mainContainer.classList.toggle('max-w-3xl', role !== 'nurse');
  }
  const fabBtn = document.getElementById('reg-fab-add');
  if (fabBtn) {
    fabBtn.classList.toggle('hidden', !(role === 'nurse' && STATE.nurseAuthorized));
  }

  // โหลดข้อมูลเฉพาะเมื่อผู้ใช้ยินยอม PDPA แล้วเท่านั้น
  if (!STATE.pdpaAccepted) return;

  if (role === 'nurse') {
    loadNurseCases();
  } else if (role === 'vhv') {
    checkVhvAccessAndRender();
  } else if (role === 'pregnant') {
    loadMyANCSummary();
    loadMyPostpartumSummary();
  }
}

function switchVhvTab(tab) {
  const isScreen = tab === 'screen';
  const isList = tab === 'list';
  const isPP = tab === 'postpartum';
  document.getElementById('vhv-screen-form').classList.toggle('hidden', !isScreen);
  document.getElementById('vhv-list-panel').classList.toggle('hidden', !isList);
  const ppPanel = document.getElementById('vhv-postpartum-panel');
  if (ppPanel) ppPanel.classList.toggle('hidden', !isPP);

  document.querySelectorAll('.vhv-tab-btn').forEach(btn => {
    const active = btn.getAttribute('data-vhv-tab') === tab;
    btn.className = active
      ? 'vhv-tab-btn min-h-[48px] px-1.5 rounded-xl font-display font-semibold text-xs sm:text-sm bg-medical-600 text-white shadow-sm transition'
      : 'vhv-tab-btn min-h-[48px] px-1.5 rounded-xl font-display font-semibold text-xs sm:text-sm text-slate-600 hover:bg-medical-50 transition';
  });

  if (isList) {
    loadVhvCases();
  } else if (isPP) {
    loadVhvPostpartumList();
  }
}

// ----------------------------------------------------------------------------
// 5. API CALLS & DEMO FALLBACK
// ----------------------------------------------------------------------------
async function callBackend(payload) {
  if (STATE.isDemoMode) {
    return handleDemoBackend(payload);
  }

  // ใช้ text/plain เพื่อหลีกเลี่ยง CORS Preflight (OPTIONS) บน Google Apps Script Web App
  const res = await fetch(APP_CONFIG.GAS_WEB_APP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    throw new Error('เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
  }
  return await res.json();
}

async function handleAcceptPDPA() {
  showLoading(true);
  try {
    await callBackend({
      action: 'recordConsent',
      userId: STATE.userId,
      displayName: STATE.displayName,
      role: STATE.role
    });
    STATE.pdpaAccepted = true;
    try {
      sessionStorage.setItem('ANC_PDPA_ACCEPTED_' + STATE.userId, '1');
    } catch (e) {}
    document.getElementById('pdpa-gate').classList.add('hidden');
    showToast('บันทึกความยินยอม PDPA เรียบร้อยแล้ว', 'success');
    if (STATE.role === 'nurse') {
      loadNurseCases();
    } else if (STATE.role === 'vhv') {
      checkVhvAccessAndRender();
    } else if (STATE.role === 'pregnant') {
      loadMyANCSummary();
      loadMyPostpartumSummary();
    }
  } catch (err) {
    showToast('ไม่สามารถบันทึกความยินยอมได้: ' + err.message, 'error');
  } finally {
    showLoading(false);
  }
}
async function handleVhvSubmit(e) {
  e.preventDefault();
  if (!document.getElementById('vhv-verbal-consent').checked) {
    showToast('กรุณายืนยันว่าได้รับความยินยอมด้วยวาจาจากหญิงตั้งครรภ์แล้ว', 'error');
    return;
  }

  const riskFactors = Array.from(document.querySelectorAll('input[name="vhv-risk"]:checked')).map(el => el.value);
  const payload = {
    action: 'createCaseVHV',
    patientName: document.getElementById('vhv-patient-name').value.trim(),
    phone: document.getElementById('vhv-phone').value.trim(),
    village: document.getElementById('vhv-village').value.trim(),
    lmpDate: document.getElementById('vhv-lmp').value,
    riskFactors: riskFactors,
    verbalConsent: true,
    vhvUserId: STATE.userId,
    vhvName: STATE.displayName
  };

  showLoading(true);
  try {
    const res = await callBackend(payload);
    if (res.status === 'ok') {
      showToast(`บันทึกเคส ${res.caseId} สำเร็จ!`, 'success');
      e.target.reset();
      document.getElementById('vhv-ga-preview').classList.add('hidden');
      switchVhvTab('list');
    } else {
      showToast(res.message || 'เกิดข้อผิดพลาด', 'error');
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    showLoading(false);
  }
}
async function loadVhvCases() {
  showLoading(true);
  try {
    const res = await callBackend({
      action: 'getCasesVHV',
      vhvUserId: STATE.userId
    });
    const container = document.getElementById('vhv-cases-container');
    const cases = res.cases || [];

    if (cases.length === 0) {
      container.innerHTML = `<div class="bg-white rounded-2xl p-8 text-center text-slate-500 border border-slate-200">ยังไม่มีรายชื่อเคสในความดูแลของท่าน</div>`;
      return;
    }

    container.innerHTML = cases.map(c => {
      const hasGa = c.gaWeeks !== null && c.gaWeeks !== undefined && c.gaWeeks !== '';
      const gaText = hasGa ? `อายุครรภ์ ${c.gaWeeks} สัปดาห์ ${c.gaDays || 0} วัน` : 'อายุครรภ์ รอระบุ LMP';
      return `
      <div class="bg-white rounded-2xl p-4 border border-medical-100 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-xs font-mono bg-slate-100 text-slate-600 px-2 py-0.5 rounded">${escapeHtml(c.caseId)}</span>
            <strong class="text-lg font-display text-slate-800">${escapeHtml(c.maskedName)}</strong>
          </div>
          <p class="text-sm text-slate-600 mt-1">📍 ${escapeHtml(c.village)} • ${escapeHtml(gaText)}</p>
          <p class="text-xs text-slate-500">ครบกำหนด &lt; 12 สัปดาห์: ${formatThaiDate(c.deadline12W)}</p>
        </div>
        <span class="self-start sm:self-center px-3 py-1.5 rounded-full text-sm font-bold ${getStatusBadgeClass(c.status)}">
          ${escapeHtml(c.status)}
        </span>
      </div>
    `;
    }).join('');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    showLoading(false);
  }
}
async function lookupAndFillByHN(role) {
  const inputId = role === 'vhv' ? 'vhv-hn-lookup' : 'preg-hn-lookup';
  const verifyId = role === 'vhv' ? 'vhv-hn-verify' : 'preg-hn-verify';
  const hn = document.getElementById(inputId).value.trim();
  const verifyValue = document.getElementById(verifyId).value.trim();

  if (!hn) {
    showToast('กรุณากรอกเลข HN ก่อนกดยืนยันและดึงข้อมูล', 'error');
    document.getElementById(inputId).focus();
    return;
  }
  if (!verifyValue) {
    showToast('กรุณากรอกข้อมูลยืนยันตัวตนชั้นที่ 2 (เลขท้าย 4 ตัวเบอร์โทร หรือ อายุ) เพื่อคุ้มครองข้อมูล PDPA', 'error');
    document.getElementById(verifyId).focus();
    return;
  }

  showLoading(true);
  try {
    const res = await callBackend({
      action: 'lookupByHN',
      hn: hn,
      verifyValue: verifyValue,
      role: role,
      userId: STATE.userId
    });

    if (res.status === 'ok') {
      if (role === 'vhv') {
        document.getElementById('vhv-patient-name').value = res.patientName || '';
        if (res.village) document.getElementById('vhv-village').value = res.village;
      } else {
        document.getElementById('preg-name').value = res.patientName || '';
        const linkQueryEl = document.getElementById('preg-link-query');
        if (linkQueryEl && !linkQueryEl.value.trim()) linkQueryEl.value = hn;
        if (res.journey) {
          renderPatientANCJourney(res.patientName, res.hn || hn, res.journey);
        }
      }
      const apptNote = res.nextAppt ? ` (${res.nextAppt})` : '';
      showToast(`ยืนยันตัวตนและดึงข้อมูล ${res.patientName} สำเร็จ${apptNote}`, 'success');
    } else {
      showToast(res.message || 'ไม่พบข้อมูลหรือข้อมูลยืนยันไม่ถูกต้อง', 'error');
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    showLoading(false);
  }
}

async function loadMyANCSummary() {
  if (!STATE.userId || STATE.userId.startsWith('GUEST-')) return;
  try {
    const res = await callBackend({
      action: 'getMyANCSummary',
      userId: STATE.userId
    });
    if (res.status === 'ok' && res.journey) {
      renderPatientANCJourney(res.patientName, res.hn, res.journey);
      const nameEl = document.getElementById('preg-name');
      if (nameEl && !nameEl.value.trim() && res.patientName) {
        nameEl.value = res.patientName;
      }
    }
  } catch (err) {
    console.info('Auto-load ANC summary skipped:', err.message);
  }
}

function renderPatientANCJourney(patientName, hn, journey) {
  const box = document.getElementById('preg-anc-journey-box');
  if (!box || !journey) return;

  const total = journey.totalTarget || 8;
  const completed = Number(journey.completedCount || 0);
  const remaining = Math.max(0, total - completed);
  const pct = Math.min(100, Math.round((completed / total) * 100));
  const nextDateFormatted = journey.nextApptDate ? formatThaiDate(journey.nextApptDate) : '';
  const ga37Formatted = journey.ga37Date ? formatThaiDate(journey.ga37Date) : '';
  const history = Array.isArray(journey.history) ? journey.history : [];

  const milestoneDots = Array.from({ length: total }, (_, idx) => {
    const num = idx + 1;
    const isDone = num <= completed;
    const isNext = num === completed + 1;
    const cls = isDone
      ? 'bg-medical-600 text-white border-medical-600 shadow-sm'
      : isNext
        ? 'bg-medical-100 text-medical-800 border-medical-400 ring-2 ring-medical-200 font-bold'
        : 'bg-slate-50 text-slate-400 border-slate-200';
    return `
      <div class="flex flex-col items-center gap-1 min-w-0">
        <div class="w-7 h-7 sm:w-8 sm:h-8 rounded-full border text-xs font-display flex items-center justify-center ${cls}">
          ${isDone ? '✓' : num}
        </div>
        <span class="text-[10px] text-slate-500">ครั้ง ${num}</span>
      </div>
    `;
  }).join('');

  const historyHtml = history.length > 0
    ? history.slice().reverse().map(item => `
        <div class="relative pl-5 pb-3 border-l-2 border-medical-200 last:border-l-transparent last:pb-0">
          <span class="absolute -left-[9px] top-1 w-4 h-4 rounded-full bg-medical-500 border-2 border-white shadow-sm"></span>
          <div class="bg-medical-50/60 border border-medical-100 rounded-xl p-3 space-y-1">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <span class="text-xs font-bold px-2 py-0.5 rounded-full bg-medical-600 text-white">รับบริการครั้งที่ ${item.visitNo}</span>
              <span class="text-xs font-semibold text-medical-800">📅 ${escapeHtml(formatThaiDate(item.visitDate))}</span>
            </div>
            <p class="text-sm text-slate-700 leading-relaxed break-words">🩺 ${escapeHtml(item.services || 'ตรวจติดตามครรภ์ตามเกณฑ์')}</p>
          </div>
        </div>
      `).join('')
    : `<div class="bg-slate-50 rounded-xl p-4 text-center text-sm text-slate-500 border border-slate-200">ยังไม่มีประวัติการรับบริการในทะเบียนฝากครรภ์</div>`;

  box.innerHTML = `
    <div class="flex items-start justify-between gap-2 border-b border-medical-100 pb-3">
      <div class="min-w-0">
        <h3 class="font-display text-lg font-bold text-medical-800 break-words">📖 สมุดฝากครรภ์ดิจิทัลของคุณแม่</h3>
        <p class="text-xs sm:text-sm text-slate-600 break-words">${escapeHtml(patientName || '-')} ${hn && hn !== '-' ? `(HN: ${escapeHtml(hn)})` : ''}</p>
      </div>
      <span class="shrink-0 px-2.5 py-1 rounded-full text-xs font-bold bg-medical-100 text-medical-800">
        ${completed}/${total} ครั้ง
      </span>
    </div>

    <!-- กล่องวันนัดครั้งถัดไป -->
    <div class="bg-gradient-to-r from-medical-600 to-medical-500 text-white rounded-2xl p-4 shadow-sm space-y-1.5">
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <span class="text-xs font-semibold bg-white/20 px-2.5 py-0.5 rounded-full">📅 นัดครั้งถัดไป</span>
        <span class="text-xs font-bold bg-white text-medical-700 px-2.5 py-0.5 rounded-full">รับบริการครั้งที่ ${journey.nextVisitNo || Math.min(total, completed + 1)}</span>
      </div>
      <p class="font-display text-xl font-bold leading-snug">
        ${nextDateFormatted ? `วันที่ ${escapeHtml(nextDateFormatted)}` : 'รอกำหนดวันนัดจากคลินิกฝากครรภ์'}
      </p>
      ${ga37Formatted ? `<p class="text-xs text-medical-100">🍼 ครบอายุครรภ์ 37 สัปดาห์ (ใกล้คลอด): วันที่ ${escapeHtml(ga37Formatted)}</p>` : ''}
    </div>

    <!-- ความคืบหน้าการฝากครรภ์ 8 ครั้ง -->
    <div class="bg-medical-50/70 border border-medical-100 rounded-2xl p-3.5 space-y-3">
      <div class="flex items-center justify-between gap-2 text-sm">
        <span class="font-display font-bold text-medical-800">ความคืบหน้าการฝากครรภ์</span>
        <span class="font-bold text-medical-700">${pct}%</span>
      </div>
      <div class="w-full h-3 bg-white rounded-full overflow-hidden border border-medical-200">
        <div class="h-full bg-gradient-to-r from-medical-500 to-softgreen-500 rounded-full transition-all duration-500" style="width: ${pct}%"></div>
      </div>
      <div class="grid grid-cols-2 gap-2 text-center">
        <div class="bg-white rounded-xl p-2.5 border border-medical-100">
          <span class="text-xs text-slate-500 block">รับบริการแล้ว</span>
          <strong class="font-display text-lg text-medical-700">${completed} ครั้ง</strong>
        </div>
        <div class="bg-white rounded-xl p-2.5 border border-medical-100">
          <span class="text-xs text-slate-500 block">เหลืออีกก่อนคลอด</span>
          <strong class="font-display text-lg ${remaining === 0 ? 'text-softgreen-600' : 'text-amber-600'}">${remaining === 0 ? 'ครบเกณฑ์แล้ว 🎉' : remaining + ' ครั้ง'}</strong>
        </div>
      </div>
      <div class="grid grid-cols-4 sm:grid-cols-8 gap-2 pt-1">
        ${milestoneDots}
      </div>
    </div>

    <!-- ประวัติการรับบริการรายครั้ง -->
    <div class="space-y-2.5">
      <h4 class="font-display font-bold text-base text-slate-800">📋 ประวัติการรับบริการที่ผ่านมา (${completed} ครั้ง)</h4>
      <div class="pt-1">
        ${historyHtml}
      </div>
    </div>
  `;

  box.classList.remove('hidden');
}

async function handleLinkPatientLine(e) {
  e.preventDefault();
  const query = document.getElementById('preg-link-query').value.trim();
  const verifyEl = document.getElementById('preg-link-verify');
  const verifyValue = verifyEl ? verifyEl.value.trim() : '';
  if (!query || !verifyValue) {
    showToast('กรุณากรอกเลข HN หรือชื่อ-สกุลเต็ม พร้อมข้อมูลยืนยันตัวตน (อายุ หรือเลขท้าย 4 ตัวเบอร์โทร)', 'error');
    return;
  }

  const resultBox = document.getElementById('preg-link-result');
  showLoading(true);
  try {
    const res = await callBackend({
      action: 'linkPatientLINE',
      userId: STATE.userId,
      query: query,
      verifyValue: verifyValue
    });

    if (res.status === 'ok') {
      if (res.patientName) {
        const nameEl = document.getElementById('preg-name');
        if (nameEl && !nameEl.value.trim()) nameEl.value = res.patientName;
      }
      const nextDateDisp = res.journey && res.journey.nextApptDate
        ? `วันที่ ${formatThaiDate(res.journey.nextApptDate)} (รับบริการครั้งที่ ${res.journey.nextVisitNo})`
        : (res.nextAppt || '-');
      resultBox.className = 'bg-softgreen-50 rounded-xl p-3.5 border border-softgreen-200 text-sm text-slate-800 space-y-1';
      resultBox.innerHTML = `
        <p class="font-bold text-softgreen-600">✅ เชื่อมต่อสำเร็จ: ${escapeHtml(res.patientName)} (HN: ${escapeHtml(res.hn)})</p>
        <p class="text-xs sm:text-sm text-slate-600">📅 นัดครั้งถัดไป: <strong>${escapeHtml(nextDateDisp)}</strong></p>
      `;
      resultBox.classList.remove('hidden');
      if (res.journey) {
        renderPatientANCJourney(res.patientName, res.hn, res.journey);
      }
      showToast('เชื่อมต่อและโหลดสมุดฝากครรภ์เรียบร้อยแล้ว', 'success');
    } else {
      resultBox.className = 'bg-amber-50 rounded-xl p-3.5 border border-amber-200 text-sm text-amber-800';
      resultBox.textContent = res.message || 'ไม่พบข้อมูลในทะเบียน';
      resultBox.classList.remove('hidden');
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    showLoading(false);
  }
}

function initFridayAppointmentOptions() {
  const selectEl = document.getElementById('preg-friday-select');
  if (!selectEl) return;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  // หาวันศุกร์ถัดไป (วันศุกร์ = 5)
  const daysUntilFriday = (5 - today.getDay() + 7) % 7;
  const firstFriday = new Date(today);
  firstFriday.setDate(today.getDate() + (daysUntilFriday === 0 ? 0 : daysUntilFriday));

  const options = [];
  for (let i = 0; i < 8; i++) {
    const d = new Date(firstFriday);
    d.setDate(firstFriday.getDate() + i * 7);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const isoVal = `${yyyy}-${mm}-${dd}`;
    const thaiLabel = `วันศุกร์ที่ ${formatThaiDate(isoVal)}`;
    options.push(`<option value="${isoVal}">${thaiLabel}</option>`);
  }
  selectEl.innerHTML = options.join('');
}

function toggleAppointmentDateInput() {
  const place = document.getElementById('preg-place').value;
  const isHospital = place === 'คลินิกฝากครรภ์ (ANC) รพ.โนนศิลา';
  const fridaySelect = document.getElementById('preg-friday-select');
  const dateInput = document.getElementById('preg-appt-date');
  const noteEl = document.getElementById('preg-friday-note');

  fridaySelect.classList.toggle('hidden', !isHospital);
  fridaySelect.required = isHospital;
  dateInput.classList.toggle('hidden', isHospital);
  dateInput.required = !isHospital;
  if (noteEl) noteEl.classList.toggle('hidden', !isHospital);
}

async function handlePregnantBooking(e) {
  e.preventDefault();
  const lmp = document.getElementById('preg-lmp').value;
  if (!lmp) {
    showToast('กรุณาเลือกวันแรกของประจำเดือนครั้งสุดท้าย (LMP) ด้านบนก่อนจองคิว', 'error');
    document.getElementById('preg-lmp').focus();
    return;
  }

  const place = document.getElementById('preg-place').value;
  const isHospital = place === 'คลินิกฝากครรภ์ (ANC) รพ.โนนศิลา';
  const appointmentDate = isHospital
    ? document.getElementById('preg-friday-select').value
    : document.getElementById('preg-appt-date').value;

  const payload = {
    action: 'bookFastTrackANC',
    userId: STATE.userId,
    displayName: STATE.displayName,
    patientName: document.getElementById('preg-name').value.trim(),
    phone: document.getElementById('preg-phone').value.trim(),
    lmpDate: lmp,
    appointmentPlace: place,
    appointmentDate: appointmentDate
  };

  showLoading(true);
  try {
    const res = await callBackend(payload);
    if (res.status === 'ok') {
      await sendLiffChatMessage(
        `✅ จองคิวฝากครรภ์ด่วน (Fast Track ANC)\nรหัสคิว: ${res.caseId}\nสถานที่: ${payload.appointmentPlace}\nวันที่: ${formatThaiDate(payload.appointmentDate)}`
      );
      showToast(res.message || `จองคิว Fast Track (${res.caseId}) สำเร็จ!`, 'success');
      e.target.reset();
      toggleAppointmentDateInput();
    } else {
      showToast(res.message || 'เกิดข้อผิดพลาด', 'error');
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    showLoading(false);
  }
}
async function loadNurseCases() {
  showLoading(true);
  try {
    const res = await callBackend({
      action: 'getCasesNurse',
      nurseUserId: STATE.userId,
      nursePin: STATE.nursePin || ''
    });

    if (res.status === 'unauthorized') {
      STATE.nurseAuthorized = false;
      STATE.nurseCasesCache = [];
      updateNurseKPIs([]);
      document.getElementById('nurse-village-summary').classList.add('hidden');
      const authWrap = document.getElementById('nurse-authorized-content');
      const gateWrap = document.getElementById('nurse-gate-container');
      const fabBtn = document.getElementById('reg-fab-add');
      if (authWrap) authWrap.classList.add('hidden');
      if (gateWrap) gateWrap.classList.remove('hidden');
      if (fabBtn) fabBtn.classList.add('hidden');
      renderNurseAccessGate(res.accessStatus || 'NOT_REGISTERED', res.message);
      return false;
    }

    STATE.nurseAuthorized = true;
    const authWrap = document.getElementById('nurse-authorized-content');
    const gateWrap = document.getElementById('nurse-gate-container');
    const fabBtn = document.getElementById('reg-fab-add');
    if (gateWrap) {
      gateWrap.classList.add('hidden');
      gateWrap.innerHTML = '';
    }
    if (authWrap) authWrap.classList.remove('hidden');
    if (fabBtn && STATE.role === 'nurse') fabBtn.classList.remove('hidden');

    if (res.staffScope) applyStaffScopeUI(res.staffScope);
    // แยกเคสทะเบียนเดิม (REG-) ออกจากแท็บ 3 เพราะมีแท็บ 2 ทะเบียน ANC 8 ครั้งแยกเต็มรูปแบบแล้ว
    STATE.nurseCasesCache = (res.cases || []).filter(c =>
      !String(c.caseId || '').startsWith('REG-') && c.source !== 'REGISTRY'
    );
    updateNurseKPIs(STATE.nurseCasesCache);
    renderVillageSummary(STATE.nurseCasesCache);
    renderNurseCases();

    // ซ่อน/แสดงปุ่มลอยตามแท็บปัจจุบัน
    if (fabBtn && STATE.role === 'nurse') {
      const showFab = STATE.nurseTab === 'dashboard' || STATE.nurseTab === 'registry';
      fabBtn.classList.toggle('hidden', !showFab);
    }

    // โหลดแดชบอร์ด, ทะเบียน ANC 8 ครั้ง และเยี่ยมหลังคลอดแบบขนานเมื่อผ่านสิทธิ์แล้ว
    if (!STATE.regLoaded) {
      STATE.regLoaded = true;
      Promise.all([loadRegDashboardStats(), loadRegPatients(), loadPostpartumCases()]).catch(err => {
        console.warn('Unified registry initial load warning:', err);
      });
    }
    return true;
  } catch (err) {
    showToast(err.message, 'error');
    return false;
  } finally {
    showLoading(false);
  }
}
function renderNurseAccessGate(accessStatus, message) {
  const container = document.getElementById('nurse-gate-container') || document.getElementById('nurse-cases-container');
  const pinBoxHtml = `
    <form id="nurse-pin-form" class="bg-medical-50 border border-medical-200 rounded-2xl p-4 space-y-3 text-left">
      <label for="nurse-pin-input" class="block text-sm font-bold text-medical-800">
        🔑 เข้าสู่ระบบด้วยรหัส PIN เจ้าหน้าที่ (ตรวจสอบที่เซิร์ฟเวอร์)
      </label>
      <div class="flex flex-col sm:flex-row gap-2">
        <input id="nurse-pin-input" type="password" inputmode="numeric" required placeholder="กรอกรหัส PIN เจ้าหน้าที่"
          class="flex-1 min-h-[48px] px-4 py-2 rounded-xl border border-medical-300 bg-white outline-none focus:border-medical-500" />
        <button type="submit"
          class="min-h-[48px] px-5 rounded-xl bg-medical-700 hover:bg-medical-800 text-white font-display font-bold shrink-0 transition">
          🔓 ยืนยัน PIN
        </button>
      </div>
    </form>
  `;

  if (accessStatus === 'PENDING') {
    container.innerHTML = `
      <div class="bg-amber-50 border border-amber-200 rounded-2xl p-6 text-center space-y-4">
        <div class="text-4xl">🔒</div>
        <h3 class="font-display font-bold text-lg text-amber-800">เฉพาะเจ้าหน้าที่คลินิกฝากครรภ์เท่านั้น</h3>
        <p class="text-sm text-amber-700">${escapeHtml(message)}</p>
        ${pinBoxHtml}
        <button type="button" onclick="loadNurseCases()"
          class="min-h-[48px] px-6 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-display font-bold transition">
          🔄 ตรวจสอบสิทธิ์อีกครั้ง
        </button>
      </div>
    `;
    bindNursePinForm();
    return;
  }

  if (accessStatus === 'NO') {
    container.innerHTML = `
      <div class="bg-red-50 border border-red-200 rounded-2xl p-6 text-center space-y-3">
        <div class="text-4xl">⛔</div>
        <h3 class="font-display font-bold text-lg text-red-800">เฉพาะเจ้าหน้าที่คลินิกฝากครรภ์เท่านั้น</h3>
        <p class="text-sm text-red-700">${escapeHtml(message)}</p>
      </div>
    `;
    return;
  }

  container.innerHTML = `
    <div class="space-y-4">
      <div class="bg-red-50 border border-red-200 rounded-2xl p-5 text-center space-y-2">
        <div class="text-4xl">🔒</div>
        <h3 class="font-display font-bold text-lg text-red-800">เฉพาะเจ้าหน้าที่คลินิกฝากครรภ์เท่านั้น</h3>
        <p class="text-sm text-red-700">${escapeHtml(message || 'ระบบสงวนสิทธิ์การเข้าถึงข้อมูลผู้รับบริการเฉพาะเจ้าหน้าที่ที่ได้รับอนุญาต')}</p>
      </div>

      ${pinBoxHtml}

      <form id="nurse-register-form" class="bg-white border border-medical-200 rounded-2xl p-5 shadow-sm space-y-4">
        <div class="flex items-center gap-3 border-b border-slate-100 pb-3">
          <div class="w-11 h-11 rounded-xl bg-medical-100 text-2xl flex items-center justify-center shrink-0">🩺</div>
          <div>
            <h3 class="font-display font-bold text-lg text-medical-800">ลงทะเบียนขอสิทธิ์เจ้าหน้าที่ รพ.โนนศิลา / รพ.สต. (Whitelist)</h3>
            <p class="text-xs sm:text-sm text-slate-500">ส่งคำขอให้เจ้าหน้าที่ รพ.โนนศิลา ตรวจสอบและอนุมัติสิทธิ์ (จำกัดสิทธิ์ รพ.สต. ละ 1 ท่านตาม PDPA)</p>
          </div>
        </div>

        <div class="space-y-3">
          <div>
            <label for="reg-nurse-name" class="block text-sm font-semibold text-slate-700 mb-1">ชื่อ-สกุล เจ้าหน้าที่ <span class="text-red-500">*</span></label>
            <input id="reg-nurse-name" type="text" required value="${escapeHtml(STATE.displayName !== 'ผู้ใช้งานทั่วไป' ? STATE.displayName : '')}" placeholder="เช่น พว.สมใจ ใจดี / จพง.สาธารณสุข"
              class="w-full min-h-[48px] px-4 py-2 rounded-xl border border-slate-300 outline-none focus:border-medical-500" />
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label for="reg-nurse-dept" class="block text-sm font-semibold text-slate-700 mb-1">เลือกหน่วยงาน / รพ.สต. <span class="text-red-500">*</span></label>
              <select id="reg-nurse-dept" required
                class="w-full min-h-[48px] px-4 py-2 rounded-xl border border-slate-300 bg-white outline-none focus:border-medical-500">
                <option value="">-- กรุณาเลือกหน่วยงาน --</option>
                <option value="คลินิกฝากครรภ์ (ANC) รพ.โนนศิลา (77652)">🏥 คลินิกฝากครรภ์ (ANC) รพ.โนนศิลา (77652)</option>
                <option value="รพ.สต.โนนแดง (04480)">รพ.สต.โนนแดง (04480)</option>
                <option value="รพ.สต.โนนศิลา (04475)">รพ.สต.โนนศิลา (04475)</option>
                <option value="รพ.สต.บ้านวังยาว (04476)">รพ.สต.บ้านวังยาว (04476)</option>
                <option value="รพ.สต.บ้านหัน (04477)">รพ.สต.บ้านหัน (04477)</option>
                <option value="รพ.สต.เปือยใหญ่ (04478)">รพ.สต.เปือยใหญ่ (04478)</option>
                <option value="รพ.สต.หนองปลาหมอ (04479)">รพ.สต.หนองปลาหมอ (04479)</option>
              </select>
            </div>
            <div>
              <label for="reg-nurse-phone" class="block text-sm font-semibold text-slate-700 mb-1">เบอร์โทรติดต่อ</label>
              <input id="reg-nurse-phone" type="tel" placeholder="08X-XXX-XXXX"
                class="w-full min-h-[48px] px-4 py-2 rounded-xl border border-slate-300 outline-none focus:border-medical-500" />
            </div>
          </div>
        </div>

        <button type="submit"
          class="w-full min-h-[50px] rounded-xl bg-gradient-to-r from-medical-600 to-softgreen-600 text-white font-display font-bold text-base shadow-md">
          📩 ส่งคำขอสิทธิ์เข้าใช้งาน
        </button>
      </form>
    </div>
  `;

  bindNursePinForm();
  document.getElementById('nurse-register-form').addEventListener('submit', handleNurseAccessRequest);
}

function bindNursePinForm() {
  const form = document.getElementById('nurse-pin-form');
  if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = document.getElementById('nurse-pin-input').value.trim();
    if (!pin) return;
    STATE.nursePin = pin;
    const ok = await loadNurseCases();
    if (!ok) {
      STATE.nursePin = '';
      showToast('รหัส PIN ไม่ถูกต้อง หรือยังไม่ได้ตั้งค่าสิทธิ์', 'error');
    } else {
      showToast('ยืนยันรหัส PIN เจ้าหน้าที่สำเร็จ', 'success');
    }
  });
}

async function handleNurseAccessRequest(e) {
  e.preventDefault();
  showLoading(true);
  try {
    const res = await callBackend({
      action: 'requestNurseAccess',
      nurseUserId: STATE.userId,
      nurseName: document.getElementById('reg-nurse-name').value.trim(),
      department: document.getElementById('reg-nurse-dept').value.trim(),
      phone: document.getElementById('reg-nurse-phone').value.trim()
    });
    if (res.status === 'ok') {
      showToast(res.message, 'success');
      if (res.accessStatus === 'YES') {
        await loadNurseCases();
      } else {
        renderNurseAccessGate('PENDING', res.message);
      }
    } else {
      showToast(res.message || 'ไม่สามารถส่งคำขอได้', 'error');
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    showLoading(false);
  }
}

function renderVillageSummary(cases) {
  const box = document.getElementById('nurse-village-summary');
  const tableEl = document.getElementById('nurse-village-table');
  if (!cases || cases.length === 0) {
    box.classList.add('hidden');
    return;
  }

  const map = {};
  cases.forEach(c => {
    const area = String(c.village || '').trim() || 'ไม่ระบุหมู่บ้าน/ชุมชน';
    if (!map[area]) map[area] = { total: 0, success12w: 0, red: 0 };
    map[area].total += 1;
    if (c.status === 'ฝากครรภ์สำเร็จ < 12 สัปดาห์') map[area].success12w += 1;
    if (c.urgency === 'RED') map[area].red += 1;
  });

  const sortedEntries = Object.entries(map).sort((a, b) => b[1].total - a[1].total);
  const rowsHtml = sortedEntries.map(([area, stat]) => {
    const pct = Math.round((stat.success12w / stat.total) * 100);
    return `
      <tr class="border-t border-slate-100">
        <td class="py-2 pr-3 font-medium text-slate-800">${escapeHtml(area)}</td>
        <td class="py-2 px-2 text-center">${stat.total}</td>
        <td class="py-2 px-2 text-center text-red-600 font-semibold">${stat.red}</td>
        <td class="py-2 px-2 text-center text-softgreen-600 font-semibold">${stat.success12w} (${pct}%)</td>
      </tr>
    `;
  }).join('');

  tableEl.innerHTML = `
    <table class="w-full text-sm text-left">
      <thead class="text-xs text-slate-500 bg-slate-50">
        <tr>
          <th class="py-2 pr-3">หมู่บ้าน / สถานที่</th>
          <th class="py-2 px-2 text-center">ทั้งหมด</th>
          <th class="py-2 px-2 text-center">เร่งด่วน</th>
          <th class="py-2 px-2 text-center">ฝากครรภ์ &lt; 12W</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;
  box.classList.remove('hidden');
}

function exportNurseResearchCSV() {
  const cases = STATE.nurseCasesCache || [];
  if (cases.length === 0) {
    showToast('ยังไม่มีข้อมูลเคสสำหรับส่งออก', 'error');
    return;
  }

  const headers = [
    'Case_ID', 'Village_Or_Place', 'LMP_Date', 'GA_Weeks_Current', 'GA_Days_Current',
    'Deadline_12W', 'Is_High_Risk', 'Risk_Factors', 'Status', 'GA_At_1st_ANC', 'Success_Before_12W'
  ];

  const csvCell = (val) => `"${String(val || '').replace(/"/g, '""')}"`;
  const lines = [headers.map(csvCell).join(',')];

  cases.forEach(c => {
    const isSuccess12W = c.status === 'ฝากครรภ์สำเร็จ < 12 สัปดาห์' ? 'YES' : 'NO';
    lines.push([
      c.caseId,
      c.village || c.appointmentPlace || '-',
      c.lmpDate,
      c.gaWeeks,
      c.gaDays,
      c.deadline12W,
      c.isHighRisk ? 'HIGH' : 'NORMAL',
      c.riskFactors || '-',
      c.status,
      c.gaAt1stANC || '-',
      isSuccess12W
    ].map(csvCell).join(','));
  });

  // ใส่ UTF-8 BOM (\uFEFF) เพื่อเปิดใน Microsoft Excel แล้วภาษาไทยไม่เพี้ยน
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const todayStr = toLocalISODate(new Date());
  a.href = url;
  a.download = `ANC_Research_Report_NonSila_${todayStr}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast(`ส่งออกรายงานวิจัย ${cases.length} เคสเรียบร้อยแล้ว`, 'success');
}

function updateNurseKPIs(cases) {
  const total = cases.length;
  const red = cases.filter(c => c.urgency === 'RED').length;
  const success = cases.filter(c => c.status === 'ฝากครรภ์สำเร็จ < 12 สัปดาห์').length;
  const rate = total > 0 ? Math.round((success / total) * 100) : 0;

  document.getElementById('kpi-total').textContent = total;
  document.getElementById('kpi-red').textContent = red;
  document.getElementById('kpi-success').textContent = success;
  document.getElementById('kpi-rate').textContent = `${rate}%`;
}

function renderNurseCases() {
  const filter = document.getElementById('nurse-filter').value;
  const container = document.getElementById('nurse-cases-container');
  let list = STATE.nurseCasesCache;

  if (filter === 'RED') list = list.filter(c => c.urgency === 'RED');
  if (filter === 'PENDING') list = list.filter(c => !c.status.startsWith('ฝากครรภ์'));
  if (filter === 'DONE') list = list.filter(c => c.status.startsWith('ฝากครรภ์'));

  if (list.length === 0) {
    container.innerHTML = `<div class="bg-white rounded-2xl p-8 text-center text-slate-500 border border-slate-200">ไม่พบข้อมูลเคสตามเงื่อนไขที่เลือก</div>`;
    return;
  }

  container.innerHTML = list.map(c => {
    const borderClass = c.urgency === 'RED'
      ? 'border-l-8 border-l-red-500 border-red-200 bg-red-50/30'
      : c.urgency === 'AMBER'
        ? 'border-l-8 border-l-amber-400 border-amber-200'
        : 'border-l-8 border-l-softgreen-500 border-medical-100';

    const isCompleted = c.status.startsWith('ฝากครรภ์');
    const isFromRegistry = c.source === 'registry' || String(c.caseId || '').startsWith('HN-') || String(c.caseId || '').startsWith('REG-');

    const apptTitle = c.nextVisitNo
      ? `นัดครั้งถัดไป (ครั้งที่ ${c.nextVisitNo})`
      : (c.appointmentDate ? 'วันนัดหมาย' : 'ครบกำหนด < 12W');
    const apptDisplay = c.nextVisitNo
      ? (c.nextApptDate ? formatThaiDate(c.nextApptDate) : `รอนัดครั้งที่ ${c.nextVisitNo}`)
      : formatThaiDate(c.appointmentDate || c.deadline12W);

    const gaDisplayText = c.gaDisplay
      ? c.gaDisplay
      : (c.gaWeeks !== null && c.gaWeeks !== undefined && c.gaWeeks !== ''
        ? `${c.gaWeeks} สัปดาห์ ${c.gaDays || 0} วัน`
        : 'รอระบุ LMP');
    const cacheIdx = STATE.nurseCasesCache.indexOf(c);

    return `
      <div class="bg-white rounded-2xl p-4 border shadow-sm space-y-3 ${borderClass}">
        <div class="flex items-start justify-between gap-2 flex-wrap">
          <div>
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-xs font-mono bg-slate-100 px-2 py-0.5 rounded text-slate-700">${escapeHtml(c.caseId)}</span>
              <strong class="font-display text-lg text-slate-900">${escapeHtml(c.patientName)}</strong>
              ${c.isHighRisk ? '<span class="px-2 py-0.5 rounded-full text-xs font-bold bg-red-100 text-red-700">⚠️ เสี่ยงสูง</span>' : ''}
            </div>
            <p class="text-sm text-slate-600 mt-1">📞 ${escapeHtml(c.phone)} • 📍 ${escapeHtml(c.village)}</p>
          </div>
          <span class="px-3 py-1 rounded-full text-xs sm:text-sm font-bold ${getStatusBadgeClass(c.status)}">
            ${escapeHtml(c.status)}
          </span>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-3 gap-2 text-sm bg-slate-50 p-3 rounded-xl">
          <div><span class="text-xs text-slate-500 block">อายุครรภ์ปัจจุบัน</span><strong class="${gaDisplayText === 'รอระบุ LMP' ? 'text-amber-700' : 'text-slate-900'}">${escapeHtml(gaDisplayText)}</strong></div>
          <div><span class="text-xs text-slate-500 block">${escapeHtml(apptTitle)}</span><strong class="text-medical-800">${escapeHtml(apptDisplay)}</strong></div>
          <div class="col-span-2 sm:col-span-1"><span class="text-xs text-slate-500 block">ผู้คัดกรอง / นัดหมาย</span><strong>${escapeHtml(c.appointmentPlace || c.vhvName)}</strong></div>
        </div>

        ${c.riskFactors ? `<p class="text-xs text-red-700 bg-red-50 px-3 py-2 rounded-lg">ปัจจัยเสี่ยง: ${escapeHtml(c.riskFactors)}</p>` : ''}
        ${c.gaAt1stANC ? `<p class="text-sm text-softgreen-600 font-semibold">✅ บันทึก GA at 1st ANC: ${escapeHtml(c.gaAt1stANC)}</p>` : ''}

        ${!isCompleted && !isFromRegistry ? `
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button type="button" onclick="openAncModalByIndex(${cacheIdx})"
              class="w-full min-h-[46px] px-3 rounded-xl bg-medical-600 hover:bg-medical-700 text-white font-display font-semibold text-sm transition">
              🩺 ยืนยัน 1st ANC &amp; บันทึก GA จริง
            </button>
            <button type="button" onclick="transferProactiveCaseToRegistry(${cacheIdx})"
              class="w-full min-h-[46px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-display font-semibold text-sm transition">
              ✨ รับเข้าทะเบียน ANC 8 ครั้ง
            </button>
          </div>
        ` : ''}
        ${!isCompleted && isFromRegistry ? `
          <p class="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
            ℹ️ ข้อมูลอ้างอิงจากทะเบียนคลินิก ANC เดิม (อ่านอย่างเดียว — แก้ไขสถานะได้ที่ไฟล์ทะเบียนหลัก)
          </p>
        ` : ''}
      </div>
    `;
  }).join('');
}

function openAncModalByIndex(idx) {
  const c = STATE.nurseCasesCache[idx];
  if (!c) return;
  const rawW = Number.isFinite(Number(c.gaWeeks)) && c.gaWeeks !== null && c.gaWeeks !== '' ? Number(c.gaWeeks) : 1;
  const rawD = Number.isFinite(Number(c.gaDays)) && c.gaDays !== null && c.gaDays !== '' ? Number(c.gaDays) : 0;
  openAncModal(c.caseId, c.patientName, Math.max(1, Math.min(42, rawW)), Math.max(0, Math.min(6, rawD)));
}

function openAncModal(caseId, patientName, gaWeeks, gaDays) {
  document.getElementById('modal-case-id').value = caseId;
  document.getElementById('modal-patient-label').textContent = `${caseId} - ${patientName}`;
  document.getElementById('modal-ga-weeks').value = gaWeeks;
  document.getElementById('modal-ga-days').value = gaDays;
  document.getElementById('confirm-anc-modal').classList.remove('hidden');
}

function closeAncModal() {
  document.getElementById('confirm-anc-modal').classList.add('hidden');
}

async function handleConfirmFirstAnc(e) {
  e.preventDefault();
  const payload = {
    action: 'confirmFirstANC',
    caseId: document.getElementById('modal-case-id').value,
    gaWeeksActual: Number(document.getElementById('modal-ga-weeks').value),
    gaDaysActual: Number(document.getElementById('modal-ga-days').value),
    nurseUserId: STATE.userId,
    nursePin: STATE.nursePin || '',
    nurseName: STATE.displayName
  };

  showLoading(true);
  try {
    const res = await callBackend(payload);
    if (res.status === 'ok') {
      closeAncModal();
      showToast(`บันทึกผล "${res.finalStatus}" เรียบร้อยแล้ว`, 'success');
      await loadNurseCases();
    } else {
      showToast(res.message || 'เกิดข้อผิดพลาด', 'error');
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    showLoading(false);
  }
}
// ----------------------------------------------------------------------------
// 6. CLINICAL CALCULATION & UTILITIES
// ----------------------------------------------------------------------------
function toISODate(val) {
  if (!val) return '';
  const d = val instanceof Date ? val : parseFlexibleDate(val);
  if (!d || isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function parseFlexibleDate(val) {
  if (!val) return null;
  if (val instanceof Date && !isNaN(val.getTime())) {
    const d = new Date(val.getTime());
    if (d.getFullYear() > 2400) d.setFullYear(d.getFullYear() - 543);
    d.setHours(0, 0, 0, 0);
    return d;
  }
  const str = String(val).trim();
  // จับรูปแบบ YYYY-MM-DD ก่อน เพื่อสร้าง Local Date โดยไม่เลื่อน 1 วันจาก UTC
  const ymd = str.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
  if (ymd) {
    let year = parseInt(ymd[1], 10);
    const month = parseInt(ymd[2], 10) - 1;
    const day = parseInt(ymd[3], 10);
    if (year > 2400) year -= 543;
    const d = new Date(year, month, day);
    if (!isNaN(d.getTime())) {
      d.setHours(0, 0, 0, 0);
      return d;
    }
  }
  const dmy = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (dmy) {
    let day = parseInt(dmy[1], 10);
    let month = parseInt(dmy[2], 10) - 1;
    let year = parseInt(dmy[3], 10);
    if (year < 100) year += 2500;
    if (year > 2400) year -= 543;
    const d = new Date(year, month, day);
    if (!isNaN(d.getTime())) {
      d.setHours(0, 0, 0, 0);
      return d;
    }
  }
  const iso = new Date(str);
  if (!isNaN(iso.getTime())) {
    if (iso.getFullYear() > 2400) iso.setFullYear(iso.getFullYear() - 543);
    iso.setHours(0, 0, 0, 0);
    return iso;
  }
  return null;
}

function toLocalISODate(date) {
  if (!(date instanceof Date) || isNaN(date.getTime())) return '';
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function calculateGestationalAge(lmpStr) {
  const lmp = parseFlexibleDate(lmpStr);
  if (!lmp) {
    return { hasLmp: false, weeks: null, days: null, deadline12W: '', edc: '', gaDisplay: 'รอระบุ LMP' };
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const totalDays = Math.max(0, Math.round((today.getTime() - lmp.getTime()) / (1000 * 60 * 60 * 24)));
  const weeks = Math.floor(totalDays / 7);
  const days = totalDays % 7;

  const deadline = new Date(lmp.getTime());
  deadline.setDate(deadline.getDate() + 84); // 12 สัปดาห์

  const ga37 = new Date(lmp.getTime());
  ga37.setDate(ga37.getDate() + 259); // 37 สัปดาห์ (ครบกำหนดคลอดเบื้องต้น)

  const edc = new Date(lmp.getTime());
  edc.setDate(edc.getDate() + 280); // 40 สัปดาห์ (กำหนดคลอด EDC)

  return {
    hasLmp: true,
    weeks,
    days,
    gaDisplay: `${weeks} สัปดาห์ ${days} วัน`,
    deadline12W: toLocalISODate(deadline),
    ga37: toLocalISODate(ga37),
    edc: toLocalISODate(edc)
  };
}

function getWeeklyAdvice(weeks) {
  if (weeks <= 8) {
    return 'ช่วง 1-8 สัปดาห์: เริ่มสร้างอวัยวะสำคัญของทารก ควรรับประทานกรดโฟลิก (Folic Acid) วันละ 1 เม็ด และรีบมาฝากครรภ์ครั้งแรกที่ รพ.โนนศิลา เพื่อตรวจคัดกรองสุขภาพเบื้องต้นครับ';
  }
  if (weeks <= 12) {
    return 'ช่วง 9-12 สัปดาห์: เป็นช่วงเวลาทองของการฝากครรภ์ครั้งแรก! ควรรีบเข้ารับการฝากครรภ์ก่อนครบ 12 สัปดาห์ เพื่อตรวจเลือด อัลตราซาวด์ประเมินอายุครรภ์ และรับวิตามินบำรุงครรภ์ครบถ้วน';
  }
  if (weeks <= 24) {
    return 'ช่วงไตรมาสที่ 2: อาการแพ้ท้องมักดีขึ้น ควรรับประทานอาหารครบ 5 หมู่ เน้นธาตุเหล็ก แคลเซียม และมาตรวจตามนัดอย่างสม่ำเสมอ';
  }
  return 'ช่วงไตรมาสที่ 3: หมั่นสังเกตการดิ้นของทารก เตรียมความพร้อมสำหรับการคลอด และมาตรวจตามนัดใกล้ชิด หากมีอาการผิดปกติให้รีบมาโรงพยาบาลทันที';
}

function formatThaiDate(dateStr) {
  if (!dateStr || dateStr === '-') return '-';
  const d = parseFlexibleDate(dateStr);
  if (!d) return dateStr;
  return d.toLocaleDateString('th-TH', { year: 'numeric', month: 'short', day: 'numeric' });
}

function getStatusBadgeClass(status) {
  if (status === 'ฝากครรภ์สำเร็จ < 12 สัปดาห์') return 'bg-softgreen-100 text-softgreen-600';
  if (status === 'ฝากครรภ์ล่าช้า >= 12 สัปดาห์') return 'bg-slate-200 text-slate-700';
  if (status === 'นัดหมายแล้ว') return 'bg-medical-100 text-medical-700';
  return 'bg-amber-100 text-amber-800';
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showLoading(show) {
  document.getElementById('loading-overlay').classList.toggle('hidden', !show);
}

function showToast(msg, type = 'success') {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.className = `fixed bottom-6 left-1/2 -translate-x-1/2 z-50 max-w-sm w-[90%] px-4 py-3 rounded-xl shadow-lg text-white font-medium text-center text-base ${
    type === 'error' ? 'bg-red-600' : 'bg-medical-700'
  }`;
  toast.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.add('hidden');
    toastTimer = null;
  }, 3500);
}

// ----------------------------------------------------------------------------
// 7. DEMO MODE LOCAL STORAGE MOCK (Public Demo Sandbox — ข้อมูลจำลองทั้งหมด)
// ----------------------------------------------------------------------------
function getDemoSeedCases() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const shiftDate = (days) => {
    const d = new Date(today);
    d.setDate(d.getDate() + days);
    return toLocalISODate(d);
  };
  return [
    {
      caseId: 'HN-670000123',
      patientName: 'น.ส.สายใจ ใจดี (ตัวอย่าง)',
      phone: 'HN: 670000123 | อายุ 28 ปี | สิทธิ: บัตรทอง (UC) | มาแล้ว 4/8 ครั้ง',
      village: 'ม.1 ต.โนนศิลา',
      lmpDate: shiftDate(-164),
      gaWeeks: 23,
      gaDays: 3,
      gaDisplay: '23 สัปดาห์ 3 วัน',
      deadline12W: shiftDate(5),
      nextApptDate: shiftDate(5),
      nextVisitNo: 5,
      nextApptLabel: `นัดครั้งถัดไป (ครั้งที่ 5): ${shiftDate(5)}`,
      riskFactors: '',
      isHighRisk: false,
      vhvName: 'อสม.สมศรี (ตัวอย่าง)',
      appointmentPlace: 'คลินิกฝากครรภ์ รพ.โนนศิลา',
      appointmentDate: shiftDate(5),
      gaAt1stANC: 'ฝากครรภ์ครั้งที่ 1 (≤ 12 สัปดาห์)',
      status: 'ฝากครรภ์สำเร็จ < 12 สัปดาห์',
      urgency: 'GREEN'
    },
    {
      caseId: 'ANC-DEMO-201',
      patientName: 'นางสมหญิง รักลูก (ตัวอย่าง)',
      phone: '089-XXX-1122',
      village: 'ม.5 ต.บ้านหัน',
      lmpDate: shiftDate(-78),
      gaWeeks: 11,
      gaDays: 1,
      gaDisplay: '11 สัปดาห์ 1 วัน',
      deadline12W: shiftDate(6),
      riskFactors: 'อายุมากกว่า 35 ปี, มีโรคประจำตัว (ความดันสูง)',
      isHighRisk: true,
      vhvName: 'อสม.มาลี (ตัวอย่าง)',
      appointmentPlace: 'รพ.สต. บ้านหัน',
      appointmentDate: shiftDate(3),
      status: 'รอตรวจ',
      urgency: 'RED'
    },
    {
      caseId: 'HN-670000456',
      patientName: 'น.ส.กานดา สุขสันต์ (ตัวอย่าง)',
      phone: 'HN: 670000456 | อายุ 16 ปี | สิทธิ: บัตรทอง (UC) | มาแล้ว 2/8 ครั้ง',
      village: 'ม.2 ต.หนองปลาหมอ',
      lmpDate: shiftDate(-110),
      gaWeeks: 15,
      gaDays: 5,
      gaDisplay: '15 สัปดาห์ 5 วัน',
      deadline12W: shiftDate(8),
      nextApptDate: shiftDate(8),
      nextVisitNo: 3,
      riskFactors: 'อายุน้อยกว่า 17 ปี (Teenage Pregnancy)',
      isHighRisk: true,
      vhvName: 'ทะเบียนคลินิก ANC (ตัวอย่าง)',
      appointmentPlace: 'คลินิกฝากครรภ์ รพ.โนนศิลา',
      appointmentDate: shiftDate(8),
      gaAt1stANC: 'ฝากครรภ์ครั้งที่ 1 (≤ 12 สัปดาห์)',
      status: 'ฝากครรภ์สำเร็จ < 12 สัปดาห์',
      urgency: 'RED'
    },
    {
      caseId: 'ANC-DEMO-204',
      patientName: 'น.ส.พรทิพย์ แสนดี (ตัวอย่าง)',
      phone: '081-XXX-3344',
      village: 'ม.1 ต.โนนศิลา',
      lmpDate: shiftDate(-60),
      gaWeeks: 8,
      gaDays: 4,
      gaDisplay: '8 สัปดาห์ 4 วัน',
      deadline12W: shiftDate(24),
      riskFactors: '',
      isHighRisk: false,
      vhvName: 'อสม.สมศรี (ตัวอย่าง)',
      appointmentPlace: 'คลินิกฝากครรภ์ รพ.โนนศิลา',
      appointmentDate: shiftDate(12),
      status: 'นัดหมายแล้ว',
      urgency: 'AMBER'
    },
    {
      caseId: 'HN-670000789',
      patientName: 'นางวิไลวรรณ มีสุข (ตัวอย่าง)',
      phone: 'HN: 670000789 | อายุ 29 ปี | สิทธิ: ประกันสังคม | มาแล้ว 6/8 ครั้ง',
      village: 'ม.4 ต.โนนแดง',
      lmpDate: shiftDate(-230),
      gaWeeks: 32,
      gaDays: 6,
      gaDisplay: '32 สัปดาห์ 6 วัน',
      deadline12W: shiftDate(10),
      nextApptDate: shiftDate(10),
      nextVisitNo: 7,
      riskFactors: '',
      isHighRisk: false,
      vhvName: 'ทะเบียนคลินิก ANC (ตัวอย่าง)',
      appointmentPlace: 'คลินิกฝากครรภ์ รพ.โนนศิลา',
      appointmentDate: shiftDate(10),
      gaAt1stANC: 'ฝากครรภ์ครั้งที่ 1 (≤ 12 สัปดาห์)',
      status: 'ฝากครรภ์สำเร็จ < 12 สัปดาห์',
      urgency: 'GREEN'
    },
    {
      caseId: 'ANC-DEMO-206',
      patientName: 'น.ส.มณีรัตน์ ใจงาม (ตัวอย่าง)',
      phone: '092-XXX-5566',
      village: 'ม.5 ต.บ้านหัน',
      lmpDate: '',
      gaWeeks: null,
      gaDays: null,
      gaDisplay: 'รอระบุ LMP',
      deadline12W: '',
      riskFactors: '',
      isHighRisk: false,
      vhvName: 'อสม.มาลี (ตัวอย่าง)',
      appointmentPlace: 'รพ.สต. บ้านหัน',
      appointmentDate: '',
      status: 'รอตรวจ',
      urgency: 'AMBER'
    }
  ];
}

function getDemoJourney() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const shiftDate = (days) => {
    const d = new Date(today);
    d.setDate(d.getDate() + days);
    return toLocalISODate(d);
  };
  return {
    totalTarget: 8,
    completedCount: 4,
    remainingCount: 4,
    progressPct: 50,
    nextVisitNo: 5,
    nextApptDate: shiftDate(5),
    nextApptText: `นัดครั้งถัดไป (ครั้งที่ 5): ${shiftDate(5)}`,
    ga37Date: shiftDate(95),
    history: [
      { visitNo: 1, visitDate: shiftDate(-95), services: 'ฝากครรภ์ครั้งแรก, เจาะเลือด Lab1, ตรวจฟัน, รับสมุดสีชมพู' },
      { visitNo: 2, visitDate: shiftDate(-65), services: 'ฟังผลเลือด, อัลตราซาวด์ประเมินอายุครรภ์, รับวิตามินบำรุงครรภ์' },
      { visitNo: 3, visitDate: shiftDate(-35), services: 'ฉีดวัคซีนไข้หวัดใหญ่, ตรวจคัดกรองเบาหวานขณะตั้งครรภ์' },
      { visitNo: 4, visitDate: shiftDate(-10), services: 'ตรวจติดตามครรภ์ตามเกณฑ์, ฟังเสียงหัวใจทารก, แนะนำการนับลูกดิ้น' }
    ]
  };
}

function handleDemoBackend(payload) {
  const KEY = 'ANC_DEMO_CASES_V2';
  let stored = JSON.parse(localStorage.getItem(KEY) || 'null');
  if (!Array.isArray(stored) || stored.length === 0) {
    stored = getDemoSeedCases();
    localStorage.setItem(KEY, JSON.stringify(stored));
  }

  if (payload.action === 'recordConsent' || payload.action === 'saveLearningResult') {
    return { status: 'ok', message: 'บันทึกข้อมูลจำลองสำเร็จ (Demo Mode)' };
  }
  if (payload.action === 'getMyANCSummary') {
    return {
      status: 'ok',
      patientName: 'น.ส.สายใจ ใจดี (ตัวอย่าง)',
      hn: '670000123',
      journey: getDemoJourney()
    };
  }
  if (payload.action === 'linkPatientLINE') {
    return {
      status: 'ok',
      patientName: 'น.ส.สายใจ ใจดี (ตัวอย่าง)',
      hn: String(payload.query || '670000123'),
      nextAppt: getDemoJourney().nextApptText,
      journey: getDemoJourney()
    };
  }
  if (payload.action === 'lookupByHN') {
    const hn = String(payload.hn || '').trim();
    const verify = String(payload.verifyValue || '').replace(/\D/g, '');
    if (hn === '670000123' && (verify === '28' || verify === '1234')) {
      return {
        status: 'ok',
        hn: '670000123',
        patientName: 'น.ส.สายใจ ใจดี (ตัวอย่าง)',
        age: '28',
        village: 'ม.1 ต.โนนศิลา',
        nextAppt: getDemoJourney().nextApptText,
        journey: getDemoJourney()
      };
    }
    return { status: 'not_found', message: 'ไม่พบข้อมูลหรือข้อมูลยืนยันไม่ถูกต้อง (โหมด Demo ทดลองใช้ HN: 670000123 คู่อายุ 28)' };
  }
  if (payload.action === 'createCaseVHV') {
    const ga = calculateGestationalAge(payload.lmpDate);
    const caseId = 'ANC-DEMO-' + Math.floor(100 + Math.random() * 900);
    stored.unshift({
      caseId,
      patientName: payload.patientName,
      phone: payload.phone,
      village: payload.village,
      lmpDate: payload.lmpDate,
      gaWeeks: ga.weeks,
      gaDays: ga.days,
      gaDisplay: ga.gaDisplay,
      deadline12W: ga.deadline12W,
      riskFactors: payload.riskFactors.join(', '),
      isHighRisk: payload.riskFactors.length > 0,
      vhvUserId: payload.vhvUserId,
      vhvName: payload.vhvName,
      status: 'รอตรวจ',
      urgency: (ga.hasLmp && ga.weeks >= 10) || payload.riskFactors.length > 0 ? 'RED' : (ga.hasLmp && ga.weeks >= 8) ? 'AMBER' : 'GREEN'
    });
    localStorage.setItem(KEY, JSON.stringify(stored));
    return { status: 'ok', caseId };
  }
  if (payload.action === 'getCasesVHV') {
    const masked = stored.slice(0, 6).map(c => ({
      caseId: c.caseId,
      maskedName: c.patientName.split(' ').map((p, idx) => idx === 0 ? p : p.charAt(0) + '.').join(' '),
      village: c.village,
      gaWeeks: c.gaWeeks ?? 0,
      gaDays: c.gaDays ?? 0,
      deadline12W: c.deadline12W || '-',
      status: c.status
    }));
    return { status: 'ok', cases: masked };
  }
  if (payload.action === 'bookFastTrackANC') {
    const ga = calculateGestationalAge(payload.lmpDate);
    const caseId = 'FT-DEMO-' + Math.floor(100 + Math.random() * 900);
    stored.unshift({
      caseId,
      patientName: payload.patientName,
      phone: payload.phone,
      village: 'จองผ่าน Fast Track (Demo)',
      lmpDate: payload.lmpDate,
      gaWeeks: ga.weeks,
      gaDays: ga.days,
      gaDisplay: ga.gaDisplay,
      deadline12W: ga.deadline12W,
      riskFactors: '',
      isHighRisk: Boolean(ga.hasLmp && ga.weeks >= 10),
      vhvName: 'จองด้วยตนเอง (Demo)',
      appointmentPlace: payload.appointmentPlace,
      appointmentDate: payload.appointmentDate,
      status: 'นัดหมายแล้ว',
      urgency: (ga.hasLmp && ga.weeks >= 10) ? 'RED' : 'GREEN'
    });
    localStorage.setItem(KEY, JSON.stringify(stored));
    return { status: 'ok', caseId, message: `จองคิวจำลองสำเร็จ (${caseId}) — ในระบบจริงจะส่งบัตรคิว Flex เข้า LINE ทันที` };
  }
  if (payload.action === 'getCasesNurse') {
    return { status: 'ok', cases: stored };
  }
  if (payload.action === 'confirmFirstANC') {
    const idx = stored.findIndex(c => c.caseId === payload.caseId);
    if (idx !== -1) {
      const finalStatus = payload.gaWeeksActual < 12 ? 'ฝากครรภ์สำเร็จ < 12 สัปดาห์' : 'ฝากครรภ์ล่าช้า >= 12 สัปดาห์';
      stored[idx].status = finalStatus;
      stored[idx].gaAt1stANC = `${payload.gaWeeksActual} สัปดาห์ ${payload.gaDaysActual} วัน`;
      stored[idx].urgency = 'GREEN';
      localStorage.setItem(KEY, JSON.stringify(stored));
      return { status: 'ok', finalStatus };
    }
    return { status: 'error', message: 'ไม่พบเคส' };
  }
  return { status: 'ok' };
}

// ----------------------------------------------------------------------------
// 8. PARENT SCHOOL LEARNING MODULE (โรงเรียนพ่อแม่ เพื่อลูกรัก + Pre/Post Test)
// ----------------------------------------------------------------------------
const LEARN_STATE = {
  step: 'pre', // 'pre' | 'lessons' | 'post'
  chapterIdx: 0,
  preScore: null,
  postScore: null,
  isSpeaking: false,
  audioEl: null
};

const PARENT_SCHOOL_COURSE = {
  name: 'โรงเรียนพ่อแม่ เพื่อลูกรัก “สุขภาพดี สมองดี อารมณ์ดี มีความสุข”',
  chapters: [
    {
      no: 1,
      icon: '📕',
      image: 'lesson-1.jpg',
      title: 'บทที่ 1: สมุดสีชมพู & พลังรักพ่อแม่',
      highlight: 'สมองลูกเติบโตถึง 80% ของผู้ใหญ่ ตั้งแต่อยู่ในครรภ์ถึงอายุ 3 ปี',
      cards: [
        { icon: '📘', label: 'สมุดสีชมพู (Passport of Life)', text: 'เป็นเอกสารของครอบครัว ควรพกมาทุกครั้งที่รับบริการและอ่านทบทวนสม่ำเสมอ' },
        { icon: '🥗', label: 'อาหารกายครบ 5 หมู่', text: 'โปรตีน ไขมัน คาร์โบไฮเดรต วิตามิน เกลือแร่ และน้ำ เพื่อสร้างสมองลูก' },
        { icon: '💚', label: 'อาหารใจจากครอบครัว', text: 'ความรัก ความอบอุ่น การพูดคุยเอาใจใส่จากคุณพ่อช่วยให้แม่และลูกมีความสุข' }
      ]
    },
    {
      no: 2,
      icon: '🩸',
      image: 'lesson-2.jpg',
      title: 'บทที่ 2: 5 เรื่องต้องตรวจเลือด เพื่อลูกปลอดภัย',
      highlight: 'ตรวจเลือดเร็วตั้งแต่ฝากครรภ์ครั้งแรก ป้องกันลูกพิการและติดเชื้อได้',
      cards: [
        { icon: '🅰️', label: '1. กรุ๊ปเลือด & Rh', text: 'ตรวจความเข้ากันของเลือดพ่อแม่ ป้องกันทารกซีดหรือหัวใจวายในครรภ์' },
        { icon: '🧬', label: '2. โรคเลือดจางธาลัสซีเมีย', text: 'คัดกรองพาหะทางพันธุกรรมเพื่อประเมินความเสี่ยงของลูกน้อย' },
        { icon: '🛡️', label: '3–5. ไวรัสตับอักเสบบี / ซิฟิลิส / HIV', text: 'ตรวจพบและรักษาได้ทันท่วงที ป้องกันการถ่ายทอดเชื้อจากแม่สู่ลูก' }
      ]
    },
    {
      no: 3,
      icon: '💊',
      image: 'lesson-3.jpg',
      title: 'บทที่ 3: วิตามินบำรุง & โภชนาการแม่ท้อง',
      highlight: 'กินยาไตรเฟอร์ดีนทุกวันวันละ 1 เม็ด + นม 2-3 แก้ว + ไข่ 1 ฟอง',
      cards: [
        { icon: '💊', label: 'ไตรเฟอร์ดีน (กินทุกวัน)', text: 'ธาตุเหล็ก 60 มก. + ไอโอดีน 150 มคก. + โฟลิก 400 มคก. ป้องกันโลหิตจางและหลอดประสาทไม่ปิด' },
        { icon: '🐟', label: 'อาหารเสริมสมองลูก', text: 'นมจืด 2–3 แก้ว/วัน, ไข่ 1 ฟอง/วัน, ปลา ≥ 3 ครั้ง/สัปดาห์, ตับ 2–3 ครั้ง/สัปดาห์, ผักผลไม้ทุกมื้อ' },
        { icon: '🚫', label: 'สิ่งที่ควรงด & ดูแลฟัน', text: 'งดเหล้า บุหรี่ ชา กาแฟ ของหมักดอง แปรงฟันวันละ 2 ครั้ง (ฟันผุเสี่ยงคลอดก่อนกำหนด)' }
      ]
    },
    {
      no: 4,
      icon: '🚨',
      image: 'lesson-4.jpg',
      title: 'บทที่ 4: สัญญาณอันตราย & การนับลูกดิ้น',
      highlight: 'ตั้งแต่อายุครรภ์ 28 สัปดาห์ขึ้นไป ลูกต้องดิ้น ≥ 3 ครั้ง ใน 1 ชั่วโมง',
      cards: [
        { icon: '👣', label: 'วิธีนับลูกดิ้น (วันละ 3 เวลา)', text: 'นับช่วงหลังอาหารหรือก่อนนอน หากดิ้นไม่ถึง 3 ครั้งใน 1 ชั่วโมง ให้รีบมาพบแพทย์ทันที' },
        { icon: '🚑', label: 'อาการฉุกเฉินต้องมา รพ. ทันที', text: 'เลือดออก น้ำเดินใสๆ ปวดหัวมาก ตาพร่ามัว จุกแน่นยอดอก เท้าบวมกดบุ๋ม หรือปัสสาวะแสบขัด' },
        { icon: '⚠️', label: 'ระวังอุบัติเหตุ & ท่านอน', text: 'ระวังลื่นล้มในห้องน้ำ ห้ามยกของหนัก และอายุครรภ์ 4 เดือนขึ้นไปควรนอนตะแคง' }
      ]
    },
    {
      no: 5,
      icon: '🤱',
      image: 'lesson-5.jpg',
      title: 'บทที่ 5: นมแม่ทุนสมอง & หลัก 3 ด.',
      highlight: 'นมแม่อย่างเดียว 6 เดือนเต็ม ไม่ต้องให้น้ำหรืออาหารอื่น',
      cards: [
        { icon: '⚡', label: 'หลัก 3 ด. สำเร็จแน่นอน', text: '1) ดูดเร็วในห้องคลอด (โอบกอด 30–60 นาที)  2) ดูดบ่อยทุก 2–3 ชม.  3) ดูดถูกวิธีอมลึกถึงลานหัวนม' },
        { icon: '❄️', label: 'อายุการเก็บน้ำนมแม่', text: 'นอกตู้เย็น 6–8 ชม.  |  ตู้เย็นชั้นติดช่องแช่แข็ง 2 วัน  |  ช่องแช่แข็ง 3 เดือน' },
        { icon: '🧠', label: 'วัคซีนหยดแรกของชีวิต', text: 'มีสารอาหารกว่า 1,000 ชนิด ช่วยเพิ่มไอคิวและลดการติดเชื้อทางเดินหายใจ' }
      ]
    },
    {
      no: 6,
      icon: '🧸',
      image: 'lesson-6.jpg',
      title: 'บทที่ 6: กิน กอด เล่น เล่า นอน เฝ้าดูฟัน',
      highlight: 'สร้างวินัยเชิงบวก ไม่ใช้ความรุนแรง และงดหน้าจอมือถือ/ทีวีในเด็กเล็ก',
      cards: [
        { icon: '🥣', label: 'กิน & กอด', text: 'ครบ 6 เดือนเริ่มอาหารตามวัยไม่ปรุงรส โอบกอดด้วยความรักเสริมสร้าง EQ, SQ และ MQ' },
        { icon: '📖', label: 'เล่น & เล่า', text: 'ชวนลูกเล่นและเล่านิทาน (ครั้งละไม่เกิน 15 นาที) แทนการให้ดูทีวีหรือแท็บเล็ต' },
        { icon: '🦷', label: 'นอน & เฝ้าดูฟัน', text: 'แรกเกิดนอน 14–17 ชม./วัน ช่วยหลั่ง Growth Hormone และแปรงฟันด้วยยาสีฟันฟลูออไรด์ตั้งแต่ซี่แรก' }
      ]
    }
  ],
  questions: [
    {
      q: '1. สมองของทารกมีการพัฒนาอย่างรวดเร็วถึงร้อยละ 80 ของสมองผู้ใหญ่ในช่วงวัยใด?',
      options: ['ตั้งแต่แรกเกิดถึงอายุ 1 ปี', 'ตั้งแต่อยู่ในครรภ์ถึงอายุ 3 ปี', 'อายุ 3 ถึง 5 ปี', 'อายุ 6 ถึง 12 ปี'],
      answer: 1,
      explain: 'สมองจะเติบโตถึงร้อยละ 80 ของสมองผู้ใหญ่ตั้งแต่อยู่ในครรภ์มารดาจนถึงอายุประมาณ 3 ปี จึงควรดูแลตั้งแต่เริ่มตั้งครรภ์'
    },
    {
      q: '2. การตรวจเลือด 5 เรื่องเมื่อมาฝากครรภ์ครั้งแรก เพื่อลูกน้อยปลอดโรคปลอดภัย "ไม่รวม" ข้อใด?',
      options: ['กรุ๊ปเลือดและหมู่เลือดอาร์เอช (Rh)', 'โรคเลือดจางธาลัสซีเมียและซิฟิลิส', 'โรคไวรัสตับอักเสบบีและเอชไอวี (HIV)', 'ตรวจระดับไขมันคอเลสเตอรอล'],
      answer: 3,
      explain: '5 เรื่องที่ต้องตรวจเลือดคือ 1) กรุ๊ปเลือด/Rh 2) ธาลัสซีเมีย 3) ไวรัสตับอักเสบบี 4) ซิฟิลิส และ 5) เอชไอวี (HIV)'
    },
    {
      q: '3. ยาเม็ดบำรุงครรภ์ (ไตรเฟอร์ดีน) ที่คุณแม่ต้องกินวันละ 1 เม็ด ประกอบด้วยสารอาหารสำคัญ 3 ชนิดใด?',
      options: ['วิตามินซี แคลเซียม สังกะสี', 'ธาตุเหล็ก ไอโอดีน และกรดโฟลิก', 'วิตามินเอ วิตามินดี และโปรตีน', 'โอเมก้า 3 แมกนีเซียม และวิตามินอี'],
      answer: 1,
      explain: 'ยาเม็ดเสริมประกอบด้วยธาตุเหล็ก 60 มก., ไอโอดีน 150 มคก. และกรดโฟลิก 400 มคก. เพื่อป้องกันโลหิตจางและความพิการหลอดประสาทไม่ปิด'
    },
    {
      q: '4. ข้อใดคือการดูแลโภชนาการที่เหมาะสมสำหรับหญิงตั้งครรภ์?',
      options: ['ดื่มกาแฟวันละ 2 แก้วเพื่อลดอาการง่วง', 'กินอาหารหมักดองรสจัดเพื่อลดอาการแพ้ท้อง', 'ดื่มนมสดรสจืดวันละ 2–3 แก้ว กินไข่วันละ 1 ฟอง และงดแอลกอฮอล์/บุหรี่', 'งดรับประทานปลาและตับตลอดการตั้งครรภ์'],
      answer: 2,
      explain: 'หญิงตั้งครรภ์ควรดื่มนมสดรสจืดวันละ 2–3 แก้ว กินไข่วันละ 1 ฟอง ปลา/ตับสม่ำเสมอ และหลีกเลี่ยงแอลกอฮอล์ บุหรี่ คาเฟอีน และของหมักดอง'
    },
    {
      q: '5. การนับลูกดิ้น (ตั้งแต่อายุครรภ์ 28 สัปดาห์ขึ้นไป) ในเวลา 1 ชั่วโมงควรรู้สึกลูกดิ้นอย่างน้อยกี่ครั้ง?',
      options: ['อย่างน้อย 1 ครั้ง', 'อย่างน้อย 3 ครั้ง', 'อย่างน้อย 10 ครั้ง', 'อย่างน้อย 20 ครั้ง'],
      answer: 1,
      explain: 'ในเวลา 1 ชั่วโมงที่เฝ้าสังเกต ควรรู้สึกลูกดิ้นอย่างน้อย 3 ครั้ง หากไม่รู้สึกหรือไม่ถึง 3 ครั้งต้องรีบมาพบแพทย์หรือพยาบาลทันที'
    },
    {
      q: '6. อาการใดต่อไปนี้ที่คุณแม่ตั้งครรภ์ต้องรีบมาโรงพยาบาลทันที?',
      options: ['เลือดออกทางช่องคลอด มีน้ำเดิน หรือปวดศีรษะมาก ตาพร่ามัว บวมกดบุ๋ม', 'รู้สึกหิวบ่อยกว่าปกติในช่วงไตรมาสที่ 2', 'ลูกดิ้นสม่ำเสมอเกิน 3 ครั้งใน 1 ชั่วโมง', 'ง่วงนอนในช่วงบ่าย'],
      answer: 0,
      explain: 'เลือดออกทางช่องคลอด น้ำเดินใสๆ ปวดศีรษะมาก ตาพร่ามัว จุกแน่นยอดอก บวมกดบุ๋ม หรือลูกดิ้นน้อยลง เป็นสัญญาณอันตรายที่ต้องรีบมา รพ. ทันที'
    },
    {
      q: '7. ทารกแรกเกิดควรกินนมแม่อย่างเดียว (โดยไม่ต้องให้น้ำหรืออาหารอื่น) นานเท่าใด?',
      options: ['1 เดือน', '3 เดือน', '6 เดือนเต็ม', '12 เดือน'],
      answer: 2,
      explain: 'ทารกแรกเกิดถึง 6 เดือนควรกินนมแม่อย่างเดียวโดยไม่ต้องให้น้ำ เพราะนมแม่มีสารอาหารครบถ้วนและเพียงพอแล้ว'
    },
    {
      q: '8. การเก็บรักษาน้ำนมแม่ในตู้เย็น (ชั้นธรรมดาติดกับช่องแช่แข็ง) สามารถเก็บไว้ได้นานกี่วัน?',
      options: ['6–8 ชั่วโมง', '2 วัน', '14 วัน', '3 เดือน'],
      answer: 1,
      explain: 'น้ำนมแม่นอกตู้เย็นอยู่ได้ 6–8 ชม., ในตู้เย็นชั้นติดช่องแช่แข็งอยู่ได้ 2 วัน และในช่องแช่แข็งอยู่ได้ 3 เดือน'
    }
  ]
};

function switchPregTab(tab) {
  const isService = tab === 'service';
  if (isService) stopLessonSpeech();
  document.getElementById('preg-service-panel').classList.toggle('hidden', !isService);
  document.getElementById('preg-learn-panel').classList.toggle('hidden', isService);

  document.querySelectorAll('.preg-tab-btn').forEach(btn => {
    const active = btn.getAttribute('data-preg-tab') === tab;
    btn.className = active
      ? 'preg-tab-btn min-h-[48px] rounded-xl font-display font-semibold text-sm sm:text-base bg-medical-600 text-white shadow-sm transition'
      : 'preg-tab-btn min-h-[48px] rounded-xl font-display font-semibold text-sm sm:text-base text-slate-600 hover:bg-medical-50 transition';
  });

  if (!isService) {
    switchLearnStep(LEARN_STATE.step);
  }
}

function switchLearnStep(step) {
  stopLessonSpeech();
  LEARN_STATE.step = step;
  document.querySelectorAll('.learn-step-btn').forEach(btn => {
    const active = btn.getAttribute('data-learn-step') === step;
    btn.className = active
      ? 'learn-step-btn min-h-[44px] rounded-xl text-xs sm:text-sm font-display font-bold bg-medical-600 text-white transition'
      : 'learn-step-btn min-h-[44px] rounded-xl text-xs sm:text-sm font-display font-semibold text-slate-600 hover:bg-medical-50 transition';
  });

  if (step === 'pre') renderQuiz('pre');
  else if (step === 'lessons') renderLessons();
  else renderQuiz('post');
}

function stopLessonSpeech() {
  if (LEARN_STATE.audioEl) {
    try {
      LEARN_STATE.audioEl.pause();
      LEARN_STATE.audioEl.currentTime = 0;
    } catch (e) {}
    LEARN_STATE.audioEl = null;
  }
  if ('speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch (e) {}
  }
  LEARN_STATE.isSpeaking = false;
  const btn = document.getElementById('lesson-speak-btn');
  if (btn) btn.textContent = '🔊 ฟังเสียงอ่านบทนี้';
}

function toggleLessonSpeech() {
  if (LEARN_STATE.isSpeaking) {
    stopLessonSpeech();
    return;
  }
  const ch = PARENT_SCHOOL_COURSE.chapters[LEARN_STATE.chapterIdx];
  const btn = document.getElementById('lesson-speak-btn');
  const audio = new Audio(`lesson-${ch.no}.mp3`);
  LEARN_STATE.audioEl = audio;
  LEARN_STATE.isSpeaking = true;
  if (btn) btn.textContent = '⏹️ หยุดเสียงอ่าน';

  audio.onended = () => stopLessonSpeech();
  audio.onerror = () => {
    stopLessonSpeech();
    showToast('ไม่สามารถโหลดไฟล์เสียงได้ กรุณาลองใหม่อีกครั้ง', 'error');
  };

  const playPromise = audio.play();
  if (playPromise && typeof playPromise.catch === 'function') {
    playPromise.catch(() => {
      stopLessonSpeech();
      showToast('กรุณาแตะปุ่มฟังเสียงอีกครั้งเพื่อเริ่มเล่น', 'error');
    });
  }
}

function goToChapter(idx) {
  stopLessonSpeech();
  const total = PARENT_SCHOOL_COURSE.chapters.length;
  LEARN_STATE.chapterIdx = Math.max(0, Math.min(total - 1, idx));
  renderLessons();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderLessons() {
  stopLessonSpeech();
  const area = document.getElementById('learn-content-area');
  const chapters = PARENT_SCHOOL_COURSE.chapters;
  const idx = LEARN_STATE.chapterIdx;
  const ch = chapters[idx];
  const pct = Math.round(((idx + 1) / chapters.length) * 100);

  const preBanner = LEARN_STATE.preScore !== null
    ? `<div class="bg-medical-50 border border-medical-200 rounded-xl p-3 text-xs sm:text-sm text-medical-800 font-semibold">✅ คะแนนก่อนเรียน: ${LEARN_STATE.preScore} / ${PARENT_SCHOOL_COURSE.questions.length} คะแนน</div>`
    : `<div class="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs sm:text-sm text-amber-800">💡 แนะนำให้ทำ <strong>แบบทดสอบก่อนเรียน (ขั้นที่ 1)</strong> ก่อน เพื่อวัดความก้าวหน้าครับ</div>`;

  const chapterPills = chapters.map((c, i) => `
    <button type="button" onclick="goToChapter(${i})"
      class="min-h-[44px] px-3 rounded-full text-xs sm:text-sm font-display font-bold transition shrink-0 ${
        i === idx ? 'bg-medical-600 text-white shadow-sm' : 'bg-white text-slate-600 border border-slate-200 hover:bg-medical-50'
      }">
      ${c.icon} บทที่ ${c.no}
    </button>
  `).join('');

  const cardsHtml = ch.cards.map(card => `
    <div class="bg-slate-50 rounded-2xl p-3.5 border border-slate-200/80 flex items-start gap-3">
      <div class="w-10 h-10 rounded-xl bg-white border border-medical-100 flex items-center justify-center text-2xl shrink-0 shadow-xs">
        ${card.icon}
      </div>
      <div class="min-w-0">
        <h4 class="font-display font-bold text-sm sm:text-base text-medical-800">${escapeHtml(card.label)}</h4>
        <p class="text-sm text-slate-700 leading-relaxed mt-0.5">${escapeHtml(card.text)}</p>
      </div>
    </div>
  `).join('');

  const isFirst = idx === 0;
  const isLast = idx === chapters.length - 1;

  area.innerHTML = `
    ${preBanner}

    <!-- Progress Bar & Chapter Pills -->
    <div class="bg-white rounded-2xl p-3.5 border border-medical-100 shadow-sm space-y-2.5">
      <div class="flex items-center justify-between text-xs font-semibold text-medical-700">
        <span>ความคืบหน้าบทเรียน</span>
        <span>บทที่ ${idx + 1} จาก ${chapters.length} (${pct}%)</span>
      </div>
      <div class="w-full h-2.5 bg-medical-100 rounded-full overflow-hidden">
        <div class="h-full bg-gradient-to-r from-medical-500 to-softgreen-500 rounded-full transition-all duration-300" style="width: ${pct}%"></div>
      </div>
      <div class="flex gap-1.5 overflow-x-auto pb-1 pt-0.5">
        ${chapterPills}
      </div>
    </div>

    <!-- Visual Lesson Card -->
    <article class="bg-white rounded-3xl overflow-hidden border border-medical-100 shadow-md">
      <div class="relative bg-medical-50">
        <img src="${ch.image}" alt="${escapeHtml(ch.title)}" class="w-full aspect-video object-cover" />
        <span class="absolute top-3 left-3 bg-medical-700/90 backdrop-blur-xs text-white text-xs font-display font-bold px-3 py-1 rounded-full shadow">
          ${ch.icon} บทที่ ${ch.no} / ${chapters.length}
        </span>
      </div>

      <div class="p-5 space-y-4">
        <div class="flex items-start justify-between gap-2 flex-wrap">
          <h3 class="font-display font-bold text-lg sm:text-xl text-medical-800 leading-snug">${escapeHtml(ch.title)}</h3>
          <button id="lesson-speak-btn" type="button" onclick="toggleLessonSpeech()"
            class="min-h-[44px] px-3.5 rounded-xl bg-softgreen-50 text-softgreen-600 border border-softgreen-200 text-xs sm:text-sm font-display font-bold hover:bg-softgreen-100 transition shrink-0">
            🔊 ฟังเสียงอ่านบทนี้
          </button>
        </div>

        <!-- Key Takeaway Highlight -->
        <div class="bg-gradient-to-r from-medical-50 to-softgreen-50 border-l-4 border-medical-600 rounded-r-xl p-3.5">
          <span class="text-xs font-bold text-medical-700 block mb-0.5">✨ จุดจำสำคัญ</span>
          <p class="font-display font-bold text-base text-slate-800">${escapeHtml(ch.highlight)}</p>
        </div>

        <!-- Infographic Mini-Cards -->
        <div class="space-y-2.5">
          ${cardsHtml}
        </div>
      </div>
    </article>

    <!-- Slide Navigation -->
    <div class="grid grid-cols-2 gap-2.5">
      <button type="button" ${isFirst ? 'disabled' : `onclick="goToChapter(${idx - 1})"`}
        class="min-h-[48px] px-2 rounded-xl font-display font-bold text-sm sm:text-base border transition ${
          isFirst ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed' : 'bg-white text-medical-700 border-medical-300 hover:bg-medical-50'
        }">
        ← บทก่อนหน้า
      </button>
      ${isLast ? `
        <button type="button" onclick="switchLearnStep('post')"
          class="min-h-[48px] px-2 rounded-xl bg-gradient-to-r from-medical-600 to-softgreen-500 text-white font-display font-bold text-sm sm:text-base shadow-md">
          🏆 สอบหลังเรียน →
        </button>
      ` : `
        <button type="button" onclick="goToChapter(${idx + 1})"
          class="min-h-[48px] px-2 rounded-xl bg-medical-600 hover:bg-medical-700 text-white font-display font-bold text-sm sm:text-base shadow-md">
          บทถัดไป →
        </button>
      `}
    </div>
  `;
}

function renderQuiz(mode) {
  const area = document.getElementById('learn-content-area');
  const isPre = mode === 'pre';
  const title = isPre ? '📝 แบบทดสอบก่อนเรียน (Pre-test)' : '🏆 แบบทดสอบหลังเรียน (Post-test)';
  const desc = isPre
    ? 'ลองประเมินความรู้เบื้องต้นก่อนเริ่มอ่านบทเรียน (8 ข้อ) เพื่อเปรียบเทียบผลหลังเรียนครับ'
    : 'ตอบคำถามทั้ง 8 ข้อหลังอ่านบทเรียน เพื่อรับคะแนนเปรียบเทียบและเฉลยคำอธิบายครบทุกข้อ';

  const qHtml = PARENT_SCHOOL_COURSE.questions.map((item, idx) => `
    <div class="bg-white rounded-2xl p-4 border border-medical-100 shadow-sm space-y-2.5">
      <p class="font-display font-bold text-base text-slate-800 leading-snug">${escapeHtml(item.q)}</p>
      <div class="space-y-2">
        ${item.options.map((opt, optIdx) => `
          <label class="flex items-center gap-3 p-3 rounded-xl border border-slate-200 hover:bg-medical-50 cursor-pointer min-h-[46px]">
            <input type="radio" name="quiz-${mode}-${idx}" value="${optIdx}" required class="w-5 h-5 accent-medical-600 shrink-0" />
            <span class="text-sm sm:text-base text-slate-700">${escapeHtml(opt)}</span>
          </label>
        `).join('')}
      </div>
    </div>
  `).join('');

  area.innerHTML = `
    <form id="quiz-form-${mode}" class="space-y-4">
      <div class="bg-white rounded-2xl p-4 border border-medical-200">
        <h3 class="font-display font-bold text-lg text-medical-800">${title}</h3>
        <p class="text-sm text-slate-600 mt-1">${desc}</p>
      </div>
      ${qHtml}
      <button type="submit"
        class="w-full min-h-[54px] rounded-xl bg-gradient-to-r from-medical-600 to-softgreen-600 text-white font-display font-bold text-lg shadow-md">
        ${isPre ? '✅ ส่งคำตอบก่อนเรียน & เข้าสู่บทเรียน' : '🏆 ส่งคำตอบหลังเรียน & ดูเฉลยคะแนน'}
      </button>
    </form>
  `;

  document.getElementById(`quiz-form-${mode}`).addEventListener('submit', (e) => handleQuizSubmit(e, mode));
}

async function handleQuizSubmit(e, mode) {
  e.preventDefault();
  const questions = PARENT_SCHOOL_COURSE.questions;
  let score = 0;
  const userAnswers = [];

  for (let i = 0; i < questions.length; i++) {
    const selected = document.querySelector(`input[name="quiz-${mode}-${i}"]:checked`);
    const val = selected ? Number(selected.value) : -1;
    userAnswers.push(val);
    if (val === questions[i].answer) score++;
  }

  if (mode === 'pre') {
    LEARN_STATE.preScore = score;
    showToast(`คะแนนก่อนเรียน: ${score} / ${questions.length} คะแนน`, 'success');
    switchLearnStep('lessons');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }

  // Post-test: แสดงผลเปรียบเทียบ + เฉลยทุกข้อ + บันทึกลง Google Sheets
  LEARN_STATE.postScore = score;
  const preText = LEARN_STATE.preScore !== null ? `${LEARN_STATE.preScore} / ${questions.length}` : 'ไม่ได้ทำ';
  const gain = LEARN_STATE.preScore !== null ? score - LEARN_STATE.preScore : 0;
  const gainBadge = LEARN_STATE.preScore !== null
    ? `<span class="inline-block px-3 py-1 rounded-full text-sm font-bold ${gain >= 0 ? 'bg-softgreen-100 text-softgreen-600' : 'bg-amber-100 text-amber-800'}">${gain >= 0 ? '+' : ''}${gain} คะแนน</span>`
    : '';

  showLoading(true);
  try {
    await callBackend({
      action: 'saveLearningResult',
      userId: STATE.userId,
      displayName: STATE.displayName,
      courseName: PARENT_SCHOOL_COURSE.name,
      preScore: LEARN_STATE.preScore !== null ? LEARN_STATE.preScore : 0,
      postScore: score,
      totalQuestions: questions.length
    });
  } catch (err) {
    console.warn('Save learning result warning:', err);
  } finally {
    showLoading(false);
  }

  const reviewHtml = questions.map((item, idx) => {
    const isCorrect = userAnswers[idx] === item.answer;
    return `
      <div class="bg-white rounded-2xl p-4 border ${isCorrect ? 'border-softgreen-200' : 'border-red-200'} space-y-1.5">
        <p class="font-display font-bold text-sm sm:text-base text-slate-800">${isCorrect ? '✅' : '❌'} ${escapeHtml(item.q)}</p>
        <p class="text-sm text-softgreen-600 font-semibold">เฉลย: ${escapeHtml(item.options[item.answer])}</p>
        <p class="text-xs sm:text-sm text-slate-600 bg-slate-50 p-2.5 rounded-lg">💡 ${escapeHtml(item.explain)}</p>
      </div>
    `;
  }).join('');

  document.getElementById('learn-content-area').innerHTML = `
    <div class="bg-white rounded-2xl p-5 border-2 border-softgreen-500 shadow-md text-center space-y-3">
      <div class="text-4xl">🎉</div>
      <h3 class="font-display font-bold text-xl text-medical-800">สรุปผลการเรียนรู้</h3>
      <div class="grid grid-cols-2 gap-3 pt-1">
        <div class="bg-slate-50 rounded-xl p-3 border border-slate-200">
          <span class="text-xs text-slate-500 block">คะแนนก่อนเรียน</span>
          <strong class="font-display text-2xl text-slate-700">${preText}</strong>
        </div>
        <div class="bg-softgreen-50 rounded-xl p-3 border border-softgreen-200">
          <span class="text-xs text-softgreen-600 block font-semibold">คะแนนหลังเรียน</span>
          <strong class="font-display text-2xl text-softgreen-600">${score} / ${questions.length}</strong>
        </div>
      </div>
      <div>${gainBadge}</div>
      <p class="text-xs text-slate-500">บันทึกคะแนนลงระบบคลินิกฝากครรภ์ รพ.โนนศิลา เรียบร้อยแล้ว 💚</p>
      <button type="button" onclick="switchLearnStep('lessons')"
        class="min-h-[46px] px-5 rounded-xl bg-medical-600 text-white font-display font-semibold">
        📖 กลับไปทบทวนบทเรียน
      </button>
    </div>
    <h4 class="font-display font-bold text-base text-medical-800 pt-2">เฉลยและคำอธิบายครบทั้ง ${questions.length} ข้อ</h4>
    ${reviewHtml}
  `;
  window.scrollTo({ top: 0, behavior: 'smooth' });
  showToast(`บันทึกคะแนนหลังเรียน ${score}/${questions.length} สำเร็จ!`, 'success');
}


// ============================================================================
// 11. UNIFIED NURSE MODULE: แดชบอร์ดภาพรวม & ทะเบียน ANC คุณภาพ 8 ครั้ง
// ============================================================================

const REG_THAI_MONTHS = ['', 'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

const REG_ANC_CONFIG = [
  {
    idx: 1,
    title: 'ครั้งที่ 1 (≤ 12 สัปดาห์)',
    shortTitle: '≤ 12 สัปดาห์',
    nextWeeks: 4,
    chips: ['Lab 1', 'U/S', 'Td', 'ยาบำรุง', 'โรงเรียนพ่อแม่', 'ตรวจฟัน', 'ซักประวัติเสี่ยง']
  },
  {
    idx: 2,
    title: 'ครั้งที่ 2 (13 – 20 สัปดาห์)',
    shortTitle: '13 – 20 สัปดาห์',
    nextWeeks: 6,
    chips: ['ฟังผล Lab 1', 'U/S 18-20 wk', 'Td', 'ยาบำรุง', 'ตรวจครรภ์/FHS', 'ตรวจฟัน']
  },
  {
    idx: 3,
    title: 'ครั้งที่ 3 (21 – 26 สัปดาห์)',
    shortTitle: '21 – 26 สัปดาห์',
    nextWeeks: 4,
    chips: ['50g GCT / คัดกรองเบาหวาน', 'ยาบำรุง', 'ตรวจครรภ์/FHS', 'นับลูกดิ้น']
  },
  {
    idx: 4,
    title: 'ครั้งที่ 4 (27 – 30 สัปดาห์)',
    shortTitle: '27 – 30 สัปดาห์',
    nextWeeks: 4,
    chips: ['Lab 2 (Hct/VDRL/HIV)', 'Tdap/Influenza', 'ยาบำรุง', 'ตรวจครรภ์/FHS', 'โรงเรียนพ่อแม่']
  },
  {
    idx: 5,
    title: 'ครั้งที่ 5 (31 – 34 สัปดาห์)',
    shortTitle: '31 – 34 สัปดาห์',
    nextWeeks: 2,
    chips: ['ฟังผล Lab 2', 'ตรวจครรภ์/FHS', 'ยาบำรุง', 'นับลูกดิ้น', 'เตรียมคลอด']
  },
  {
    idx: 6,
    title: 'ครั้งที่ 6 (35 – 36 สัปดาห์)',
    shortTitle: '35 – 36 สัปดาห์',
    nextWeeks: 2,
    chips: ['ตรวจครรภ์/ท่าเด็ก', 'ยาบำรุง', 'อาการเจ็บครรภ์จริง', 'วางแผนคุมกำเนิด']
  },
  {
    idx: 7,
    title: 'ครั้งที่ 7 (37 – 38 สัปดาห์)',
    shortTitle: '37 – 38 สัปดาห์',
    nextWeeks: 2,
    chips: ['ประเมินครบกำหนด 37 wk', 'ตรวจครรภ์/FHS', 'ยาบำรุง', 'เตรียมตัวคลอด/เลี้ยงลูกด้วยนมแม่']
  },
  {
    idx: 8,
    title: 'ครั้งที่ 8 (39 – 40 สัปดาห์)',
    shortTitle: '39 – 40 สัปดาห์',
    nextWeeks: 1,
    chips: ['ตรวจครรภ์/FHS', 'ประเมินปากมดลูก/ส่งต่อคลอด', 'นับลูกดิ้นใกล้ชิด']
  }
];

function bindNurseUnifiedEvents() {
  // สลับ 3 แท็บพยาบาล
  document.querySelectorAll('.nurse-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      switchNurseTab(btn.getAttribute('data-nurse-tab'));
    });
  });

  // ตัวกรองแดชบอร์ด
  const fFiscal = document.getElementById('reg-filter-fiscal');
  const fCal = document.getElementById('reg-filter-calendar');
  const fMonth = document.getElementById('reg-filter-month');
  const btnReset = document.getElementById('reg-reset-filter-btn');
  const btnPng = document.getElementById('reg-download-png-btn');

  if (fFiscal) fFiscal.addEventListener('change', () => handleRegFilterChange('fiscal'));
  if (fCal) fCal.addEventListener('change', () => handleRegFilterChange('calendar'));
  if (fMonth) fMonth.addEventListener('change', () => handleRegFilterChange('month'));
  if (btnReset) btnReset.addEventListener('click', resetRegFilters);
  if (btnPng) btnPng.addEventListener('click', downloadRegChartPNG);

  // ค้นหา + กรองด่วน + Export + Refresh ทะเบียน
  const searchInput = document.getElementById('reg-search-input');
  const btnCsv = document.getElementById('reg-export-csv-btn');
  const btnRefresh = document.getElementById('reg-refresh-btn');

  if (searchInput) searchInput.addEventListener('input', filterRegPatients);
  if (btnCsv) btnCsv.addEventListener('click', exportRegPatientsCSV);
  if (btnRefresh) {
    btnRefresh.addEventListener('click', async () => {
      showLoading(true);
      try {
        await Promise.all([loadRegPatients(true), loadRegDashboardStats()]);
        showToast('รีเฟรชข้อมูลทะเบียนเรียบร้อยแล้ว', 'success');
      } finally {
        showLoading(false);
      }
    });
  }

  document.querySelectorAll('.reg-qfilter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      STATE.regQuickFilter = btn.getAttribute('data-reg-qfilter') || 'ALL';
      document.querySelectorAll('.reg-qfilter-btn').forEach(b => {
        const active = b === btn;
        b.className = active
          ? 'reg-qfilter-btn min-h-[38px] px-3 rounded-full text-xs font-bold bg-medical-600 text-white'
          : 'reg-qfilter-btn min-h-[38px] px-3 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200';
      });
      filterRegPatients();
    });
  });

  // Modal ค้นหารายเก่า + HN autofill + Risk checkbox + Submit
  const quickSearch = document.getElementById('reg-quick-search-input');
  if (quickSearch) {
    quickSearch.addEventListener('input', handleRegQuickSearch);
    document.addEventListener('click', (e) => {
      const box = document.getElementById('reg-quick-search-results');
      if (box && !quickSearch.contains(e.target) && !box.contains(e.target)) {
        box.classList.add('hidden');
      }
    });
  }

  const hnInput = document.getElementById('reg-hn');
  if (hnInput) {
    hnInput.addEventListener('blur', () => {
      const rowIdx = document.getElementById('reg-edit-row-index').value;
      if (rowIdx) return; // กำลังแก้ไขอยู่แล้ว
      const hnVal = hnInput.value.trim();
      if (!hnVal) return;
      const found = STATE.regPatients.find(p => String(p.hn || '').trim() === hnVal);
      if (found) {
        selectRegExistingPatient(found.rowIndex);
        showToast(`พบประวัติเดิม HN ${hnVal} (${found.name}) — สลับเป็นโหมดอัปเดตรายเก่าแล้ว`, 'info');
      }
    });
  }

  const chkRisk = document.getElementById('reg-chk-risk');
  if (chkRisk) {
    chkRisk.addEventListener('change', () => {
      const box = document.getElementById('reg-risk-box');
      if (box) box.classList.toggle('hidden', !chkRisk.checked);
    });
  }

  const regForm = document.getElementById('reg-edit-form');
  if (regForm) regForm.addEventListener('submit', handleRegFormSubmit);

  // สร้างช่องบันทึก ANC 8 ครั้ง & ตั้งค่าเริ่มต้นเป็นเดือนปัจจุบัน
  buildRegVisitsUI();
  initRegDefaultCurrentMonthFilter();
  bindPostpartumEvents();
}

function switchNurseTab(tab) {
  STATE.nurseTab = tab;
  document.querySelectorAll('.nurse-tab-btn').forEach(btn => {
    const active = btn.getAttribute('data-nurse-tab') === tab;
    btn.className = active
      ? 'nurse-tab-btn flex-1 min-h-[46px] px-3 rounded-xl font-display font-bold text-xs sm:text-sm bg-medical-600 text-white shadow-sm transition shrink-0'
      : 'nurse-tab-btn flex-1 min-h-[46px] px-3 rounded-xl font-display font-semibold text-xs sm:text-sm text-slate-600 hover:bg-medical-50 transition shrink-0';
  });

  const pDash = document.getElementById('nurse-panel-dashboard');
  const pReg = document.getElementById('nurse-panel-registry');
  const pPro = document.getElementById('nurse-panel-proactive');
  const pPP = document.getElementById('nurse-panel-postpartum');
  if (pDash) pDash.classList.toggle('hidden', tab !== 'dashboard');
  if (pReg) pReg.classList.toggle('hidden', tab !== 'registry');
  if (pPro) pPro.classList.toggle('hidden', tab !== 'proactive');
  if (pPP) pPP.classList.toggle('hidden', tab !== 'postpartum');

  // แสดงปุ่มลอยกรอกข้อมูล ANC เฉพาะแท็บ 1-2 เพื่อไม่ให้บังการ์ดในแท็บ 3-4
  const fabBtn = document.getElementById('reg-fab-add');
  if (fabBtn && STATE.role === 'nurse' && STATE.nurseAuthorized) {
    fabBtn.classList.toggle('hidden', !(tab === 'dashboard' || tab === 'registry'));
  }

  if (tab === 'dashboard' && regMonthlyChartInstance) {
    setTimeout(() => regMonthlyChartInstance.resize(), 60);
  } else if (tab === 'postpartum' && !STATE.ppLoaded) {
    loadPostpartumCases();
  }
}

// ----------------------------------------------------------------------------
// 11.1 ตัวกรองช่วงเวลา & แดชบอร์ดภาพรวม (TAB 1)
// ----------------------------------------------------------------------------
function initRegDefaultCurrentMonthFilter() {
  const now = new Date();
  const curMonth = now.getMonth() + 1;
  const curYearBE = now.getFullYear() + 543;
  const curFiscalBE = curMonth >= 10 ? curYearBE + 1 : curYearBE;

  const fFiscal = document.getElementById('reg-filter-fiscal');
  const fCal = document.getElementById('reg-filter-calendar');
  const fMonth = document.getElementById('reg-filter-month');

  if (fFiscal) {
    if (!Array.from(fFiscal.options).some(o => o.value === String(curFiscalBE))) {
      const opt = document.createElement('option');
      opt.value = String(curFiscalBE);
      opt.textContent = String(curFiscalBE);
      fFiscal.insertBefore(opt, fFiscal.options[1] || null);
    }
    fFiscal.value = String(curFiscalBE);
  }
  if (fCal) fCal.value = '';
  if (fMonth) fMonth.value = String(curMonth);
  updateRegFilterBadge();
}

function getRegFilterState() {
  const fiscalYear = (document.getElementById('reg-filter-fiscal') || {}).value || '';
  const calendarYear = (document.getElementById('reg-filter-calendar') || {}).value || '';
  const month = (document.getElementById('reg-filter-month') || {}).value || '';
  return { fiscalYear, calendarYear, month };
}

function updateRegFilterBadge() {
  const { fiscalYear, calendarYear, month } = getRegFilterState();
  const badge = document.getElementById('reg-filter-badge');
  const resetBtn = document.getElementById('reg-reset-filter-btn');
  const parts = [];
  if (fiscalYear) parts.push('ปีงบฯ ' + fiscalYear);
  if (calendarYear) parts.push('ปี พ.ศ. ' + calendarYear);
  if (month) parts.push('เดือน ' + (REG_THAI_MONTHS[parseInt(month, 10)] || month));

  if (badge) {
    if (parts.length > 0) {
      badge.textContent = 'กำลังกรอง: ' + parts.join(' • ');
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }
  if (resetBtn) {
    resetBtn.classList.toggle('hidden', parts.length === 0);
  }
}

function handleRegFilterChange(source) {
  const fFiscal = document.getElementById('reg-filter-fiscal');
  const fCal = document.getElementById('reg-filter-calendar');
  if (source === 'fiscal' && fFiscal && fFiscal.value && fCal) {
    fCal.value = '';
  } else if (source === 'calendar' && fCal && fCal.value && fFiscal) {
    fFiscal.value = '';
  }
  updateRegFilterBadge();
  loadRegDashboardStats();
  filterRegPatients();
}

function resetRegFilters() {
  const fFiscal = document.getElementById('reg-filter-fiscal');
  const fCal = document.getElementById('reg-filter-calendar');
  const fMonth = document.getElementById('reg-filter-month');
  if (fFiscal) fFiscal.value = '';
  if (fCal) fCal.value = '';
  if (fMonth) fMonth.value = '';
  updateRegFilterBadge();
  loadRegDashboardStats();
  filterRegPatients();
}

function syncRegYearSelectOptions(selectId, years) {
  const sel = document.getElementById(selectId);
  if (!sel || !Array.isArray(years) || years.length === 0) return;
  const currentVal = sel.value;
  const existing = new Set(Array.from(sel.options).map(o => o.value));
  years.forEach(y => {
    const sy = String(y);
    if (!existing.has(sy)) {
      const opt = document.createElement('option');
      opt.value = sy;
      opt.textContent = sy;
      sel.appendChild(opt);
    }
  });
  sel.value = currentVal;
}

async function loadRegDashboardStats() {
  const { fiscalYear, calendarYear, month } = getRegFilterState();
  try {
    let res;
    if (STATE.isDemoMode) {
      res = {
        status: 'ok',
        totalVisits: 48,
        totalPersons: 34,
        newVisits: 12,
        oldVisits: 36,
        todayStats: { dateDisplay: 'โหมดทดลอง', totalPersons: 4, newPersons: 1, oldPersons: 3 },
        fiscalYear,
        calendarYear,
        selectedMonth: month,
        availableFiscalYears: ['2570', '2569', '2568'],
        availableCalendarYears: ['2570', '2569', '2568'],
        monthlyChart: {
          orderMode: calendarYear && !fiscalYear ? 'calendar' : 'fiscal',
          monthNumbers: [10, 11, 12, 1, 2, 3, 4, 5, 6, 7, 8, 9],
          labels: ['ต.ค.', 'พ.ย.', 'ธ.ค.', 'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.'],
          newCount: [5, 7, 6, 8, 6, 5, 4, 7, 6, 5, 6, 8],
          oldCount: [18, 22, 20, 25, 21, 19, 17, 24, 22, 20, 23, 26],
          totalVisits: [23, 29, 26, 33, 27, 24, 21, 31, 28, 25, 29, 34]
        }
      };
    } else {
      res = await callBackend({
        action: 'getRegistryDashboardStats',
        nurseUserId: STATE.userId,
        nursePin: STATE.nursePin || '',
        fiscalYear,
        calendarYear,
        month
      });
    }

    if (!res || res.status !== 'ok') {
      const msg = (res && res.message) ? res.message : 'ไม่สามารถโหลดสถิติแดชบอร์ดได้';
      showToast(msg, 'error');
      return;
    }

    syncRegYearSelectOptions('reg-filter-fiscal', res.availableFiscalYears);
    syncRegYearSelectOptions('reg-filter-calendar', res.availableCalendarYears);

    const ts = res.todayStats || { dateDisplay: '-', totalPersons: 0, newPersons: 0, oldPersons: 0 };
    const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };

    setTxt('reg-kpi-today-date', ts.dateDisplay || 'ข้อมูลประจำวัน');
    setTxt('reg-kpi-today-total', ts.totalPersons || 0);
    setTxt('reg-kpi-today-new', ts.newPersons || 0);
    setTxt('reg-kpi-today-old', ts.oldPersons || 0);

    const totalV = res.totalVisits || 0;
    const totalP = res.totalPersons || 0;
    const newV = res.newVisits || 0;
    const oldV = res.oldVisits || 0;
    const newPct = totalV > 0 ? Math.round((newV / totalV) * 100) : 0;
    const oldPct = totalV > 0 ? Math.round((oldV / totalV) * 100) : 0;

    setTxt('reg-kpi-total-visits', totalV);
    setTxt('reg-kpi-total-persons', totalP);
    setTxt('reg-kpi-new', newV);
    setTxt('reg-kpi-new-sub', `คิดเป็น ${newPct}% ของการรับบริการทั้งหมด`);
    setTxt('reg-kpi-old', oldV);
    setTxt('reg-kpi-old-sub', `คิดเป็น ${oldPct}% ของการรับบริการทั้งหมด`);

    const newBar = document.getElementById('reg-kpi-new-bar');
    const oldBar = document.getElementById('reg-kpi-old-bar');
    if (newBar) newBar.style.width = `${newPct}%`;
    if (oldBar) oldBar.style.width = `${oldPct}%`;

    renderRegMonthlyChart(res);
  } catch (err) {
    console.error('loadRegDashboardStats error:', err);
  }
}

function renderRegMonthlyChart(stats) {
  const canvas = document.getElementById('reg-monthly-chart');
  const emptyEl = document.getElementById('reg-chart-empty');
  const subEl = document.getElementById('reg-chart-subtitle');
  if (!canvas || typeof Chart === 'undefined') return;

  const mc = stats.monthlyChart || {};
  const labels = mc.labels || [];
  const newData = mc.newCount || [];
  const oldData = mc.oldCount || [];
  const totalData = mc.totalVisits || [];
  const monthNumbers = mc.monthNumbers || [];
  const selMonthNum = stats.selectedMonth ? parseInt(stats.selectedMonth, 10) : null;

  if (subEl) {
    subEl.textContent = mc.orderMode === 'calendar'
      ? 'เรียงตามปีปฏิทิน (ม.ค. – ธ.ค.) • แท่งรายใหม่/รายเก่า + เส้นจำนวนครั้งรวม'
      : 'เรียงตามรอบปีงบประมาณ (ต.ค. – ก.ย.) • แท่งรายใหม่/รายเก่า + เส้นจำนวนครั้งรวม';
  }

  const hasData = totalData.some(v => v > 0);
  if (emptyEl) emptyEl.classList.toggle('hidden', hasData);

  const newColors = monthNumbers.map(m => (!selMonthNum || m === selMonthNum) ? 'rgba(13, 148, 136, 0.88)' : 'rgba(13, 148, 136, 0.25)');
  const oldColors = monthNumbers.map(m => (!selMonthNum || m === selMonthNum) ? 'rgba(14, 165, 233, 0.85)' : 'rgba(14, 165, 233, 0.25)');

  if (regMonthlyChartInstance) {
    regMonthlyChartInstance.destroy();
    regMonthlyChartInstance = null;
  }

  regMonthlyChartInstance = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          type: 'line',
          label: 'จำนวนผู้มารับบริการรวม (ครั้ง)',
          data: totalData,
          borderColor: '#7c3aed',
          backgroundColor: 'rgba(124, 58, 237, 0.12)',
          borderWidth: 2.5,
          pointRadius: 3.5,
          pointBackgroundColor: '#7c3aed',
          tension: 0.3,
          order: 0
        },
        {
          type: 'bar',
          label: 'รายใหม่ (ราย)',
          data: newData,
          backgroundColor: newColors,
          borderRadius: 6,
          order: 1
        },
        {
          type: 'bar',
          label: 'รายเก่า (ครั้ง)',
          data: oldData,
          backgroundColor: oldColors,
          borderRadius: 6,
          order: 2
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'bottom', labels: { usePointStyle: true, boxWidth: 10, font: { family: 'Sarabun', size: 12 } } }
      },
      scales: {
        y: { beginAtZero: true, ticks: { precision: 0, font: { family: 'Sarabun' } }, grid: { color: '#f1f5f9' } },
        x: { ticks: { font: { family: 'Sarabun', size: 12 } }, grid: { display: false } }
      }
    }
  });
}

function downloadRegChartPNG() {
  if (!regMonthlyChartInstance) {
    showToast('ยังไม่มีกราฟให้บันทึก', 'info');
    return;
  }
  const link = document.createElement('a');
  link.download = `ANC_Dashboard_${toISODate(new Date())}.png`;
  link.href = regMonthlyChartInstance.toBase64Image('image/png', 1);
  link.click();
  showToast('ดาวน์โหลดภาพกราฟ PNG เรียบร้อยแล้ว', 'success');
}

// ----------------------------------------------------------------------------
// 11.2 ทะเบียนคลินิกฝากครรภ์ ANC 8 ครั้ง (TAB 2)
// ----------------------------------------------------------------------------
function parseRegMultiDates(rawStr) {
  if (!rawStr) return [];
  return String(rawStr)
    .split(/[,;\n]+/)
    .map(s => s.trim())
    .filter(Boolean);
}

function regDateToIso(rawStr) {
  if (!rawStr) return '';
  const s = String(rawStr).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const parts = s.split('-');
    let y = parseInt(parts[0], 10);
    if (y > 2400) y -= 543;
    return `${y}-${parts[1]}-${parts[2]}`;
  }
  const d = parseFlexibleDate(s);
  return d ? toISODate(d) : '';
}

function getRegPatientAllVisitDates(p) {
  const arr = [];
  for (let i = 1; i <= 8; i++) {
    parseRegMultiDates(p[`anc${i}Date`]).forEach(dt => {
      const iso = regDateToIso(dt);
      if (iso) arr.push({ stage: i, iso });
    });
  }
  return arr;
}

async function loadRegPatients(forceRefresh = false) {
  // Stale-While-Revalidate: แสดงข้อมูลจากแคชในเครื่องทันที (<0.1 วิ) ระหว่างรอข้อมูลสดจากเซิร์ฟเวอร์
  if (!forceRefresh && STATE.regPatients.length === 0) {
    try {
      const cachedRaw = sessionStorage.getItem('ANC_REG_PATIENTS_CACHE_V1');
      if (cachedRaw) {
        const cachedList = JSON.parse(cachedRaw);
        if (Array.isArray(cachedList) && cachedList.length > 0) {
          STATE.regPatients = cachedList;
          renderRegTodayVisits();
          renderRegUpcomingAppointments();
          filterRegPatients();
        }
      }
    } catch (e) {}
  }

  try {
    let res;
    if (STATE.isDemoMode) {
      const todayIso = toISODate(new Date());
      res = {
        status: 'ok',
        patients: [
          {
            rowIndex: 4, no: 1, name: 'นางสาวมาลี สุขใจ (ตัวอย่าง)', hn: '6900123', age: 26,
            privilege: 'บัตรทอง (UC)', gravida: '1', term: '0', preterm: '0', abortion: '0', living: '0', lastYear: '',
            risk: 'ปกติ (ไม่มีความเสี่ยง)', edd37wk: '2026-12-25',
            anc1Date: todayIso, anc1Activity: 'Lab 1, U/S, ยาบำรุง', anc1Appoint: toISODate(calcRegFridayInTargetWeek(todayIso, 4)),
            anc2Date: '', anc2Activity: '', anc2Appoint: '',
            anc3Date: '', anc3Activity: '', anc3Appoint: '',
            anc4Date: '', anc4Activity: '', anc4Appoint: '',
            anc5Date: '', anc5Activity: '', anc5Appoint: '',
            anc6Date: '', anc6Activity: '', anc6Appoint: '',
            anc7Date: '', anc7Activity: '', anc7Appoint: '',
            anc8Date: '', anc8Activity: '', anc8Appoint: '',
            note: 'รพ.สต.บ้านหัน'
          }
        ]
      };
    } else {
      res = await callBackend({
        action: 'getRegistryPatients',
        nurseUserId: STATE.userId,
        nursePin: STATE.nursePin || '',
        forceRefresh: Boolean(forceRefresh)
      });
    }

    if (!res || res.status !== 'ok') {
      const msg = (res && res.message) ? res.message : 'ไม่สามารถโหลดข้อมูลทะเบียนได้';
      showToast(msg, 'error');
      const tbody = document.getElementById('reg-table-body');
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="6" class="text-center py-6 px-4 text-rose-600 font-semibold">⚠️ ${escapeHtml(msg)}</td></tr>`;
      }
      return;
    }
    STATE.regPatients = res.patients || [];
    try {
      sessionStorage.setItem('ANC_REG_PATIENTS_CACHE_V1', JSON.stringify(STATE.regPatients));
    } catch (e) {}
    renderRegTodayVisits();
    renderRegUpcomingAppointments();
    filterRegPatients();
  } catch (err) {
    console.error('loadRegPatients error:', err);
  }
}

function renderRegTodayVisits() {
  const container = document.getElementById('reg-today-container');
  const badge = document.getElementById('reg-today-badge');
  const sub = document.getElementById('reg-today-sub');
  if (!container) return;

  const todayIso = toISODate(new Date());
  if (sub) sub.textContent = `รายชื่อที่บันทึกวันที่รับบริการตรงกับวันนี้ (${formatThaiDate(todayIso)})`;

  const todayItems = [];
  STATE.regPatients.forEach(p => {
    const visits = getRegPatientAllVisitDates(p);
    const todayStages = visits.filter(v => v.iso === todayIso).map(v => v.stage);
    if (todayStages.length > 0) {
      const sortedAll = visits.slice().sort((a, b) => a.iso.localeCompare(b.iso));
      const isNewToday = sortedAll.length > 0 && sortedAll[0].iso === todayIso;
      todayItems.push({ patient: p, stages: [...new Set(todayStages)], isNewToday });
    }
  });

  if (badge) badge.textContent = `${todayItems.length} ราย`;

  if (todayItems.length === 0) {
    container.innerHTML = `<p class="text-sm text-slate-400 py-4 text-center">ยังไม่มีผู้มารับบริการที่บันทึกวันนี้</p>`;
    return;
  }

  container.innerHTML = todayItems.map(item => {
    const p = item.patient;
    const stageBadges = item.stages.map(s => `<span class="px-2 py-0.5 rounded-full text-xs font-bold bg-medical-100 text-medical-700">ครั้งที่ ${s}</span>`).join(' ');
    const typeBadge = item.isNewToday
      ? `<span class="px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-700">รายใหม่</span>`
      : `<span class="px-2 py-0.5 rounded-full text-xs font-bold bg-sky-100 text-sky-700">รายเก่า</span>`;
    return `
      <div class="py-2.5 flex items-center justify-between gap-3">
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 flex-wrap">
            <strong class="text-sm text-slate-800 truncate">${escapeHtml(p.name)}</strong>
            ${typeBadge} ${stageBadges}
          </div>
          <p class="text-xs text-slate-500">HN: ${escapeHtml(p.hn || '-')} • อายุ ${escapeHtml(String(p.age || '-'))} ปี</p>
        </div>
        <button type="button" onclick="openRegEditModal(${p.rowIndex})"
          class="min-h-[38px] px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-bold shrink-0">
          ✏️ ดู/แก้ไข
        </button>
      </div>
    `;
  }).join('');
}

function renderRegUpcomingAppointments() {
  const container = document.getElementById('reg-upcoming-container');
  if (!container) return;

  const todayIso = toISODate(new Date());
  const upcoming = [];

  STATE.regPatients.forEach(p => {
    for (let i = 1; i <= 8; i++) {
      const apptIso = regDateToIso(p[`anc${i}Appoint`]);
      if (!apptIso || apptIso < todayIso) continue;
      // ซ่อนนัดหมายหากผู้รับบริการมาตรวจครั้งถัดไปแล้ว (หรือมาตรวจรอบใหม่หลังวันที่บันทึก)
      if (i < 8) {
        const nextDates = parseRegMultiDates(p[`anc${i + 1}Date`]);
        if (nextDates.length > 0) continue;
      }
      const nextLabel = i < 8 ? `นัดครั้งที่ ${i + 1}` : 'นัดหลังครั้งที่ 8';
      upcoming.push({ patient: p, apptIso, nextLabel });
    }
  });

  upcoming.sort((a, b) => a.apptIso.localeCompare(b.apptIso));

  if (upcoming.length === 0) {
    container.innerHTML = `<p class="text-sm text-slate-400 py-3 text-center">ไม่มีรายการนัดหมายที่ใกล้จะถึง</p>`;
    return;
  }

  container.innerHTML = upcoming.slice(0, 12).map(u => {
    const p = u.patient;
    const isToday = u.apptIso === todayIso;
    return `
      <div class="p-3 rounded-xl border ${isToday ? 'bg-amber-50 border-amber-300' : 'bg-slate-50 border-slate-200'} flex items-center justify-between gap-3">
        <div class="min-w-0">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="px-2 py-0.5 rounded-full text-xs font-bold ${isToday ? 'bg-amber-500 text-white' : 'bg-medical-100 text-medical-700'}">
              ${isToday ? '📌 นัดวันนี้' : formatThaiDate(u.apptIso)}
            </span>
            <span class="text-xs font-semibold text-slate-600">${u.nextLabel}</span>
          </div>
          <p class="font-bold text-sm text-slate-800 mt-1 truncate">${escapeHtml(p.name)} <span class="font-normal text-xs text-slate-500">(HN: ${escapeHtml(p.hn || '-')})</span></p>
        </div>
        <button type="button" onclick="openRegEditModal(${p.rowIndex})"
          class="min-h-[38px] px-3 rounded-xl bg-white hover:bg-medical-50 text-medical-700 border border-medical-200 text-xs font-bold shrink-0">
          📝 บันทึกตรวจ
        </button>
      </div>
    `;
  }).join('');
}

function isRegHighRisk(riskStr) {
  const r = String(riskStr || '').trim();
  return r !== '' && !r.includes('ปกติ') && !r.includes('ไม่มีความเสี่ยง') && r !== '-';
}

function filterRegPatients() {
  const q = ((document.getElementById('reg-search-input') || {}).value || '').trim().toLowerCase();
  const { fiscalYear, calendarYear, month } = getRegFilterState();
  const selMonthNum = month ? parseInt(month, 10) : null;
  const todayIso = toISODate(new Date());

  const filtered = STATE.regPatients.filter(p => {
    // 1. ค้นหา ชื่อ / HN / หมายเหตุ
    if (q) {
      const hay = `${p.name || ''} ${p.hn || ''} ${p.note || ''} ${p.risk || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }

    // 2. กรองตามช่วงเวลา (ปีงบฯ / ปี พ.ศ. / เดือน) — เช็กทุกวันที่มาตรวจทั้ง 8 ครั้ง
    if (fiscalYear || calendarYear || selMonthNum) {
      const visits = getRegPatientAllVisitDates(p);
      const matchedTime = visits.some(v => {
        const parts = v.iso.split('-');
        if (parts.length !== 3) return false;
        const yCE = parseInt(parts[0], 10);
        const m = parseInt(parts[1], 10);
        const yBE = yCE + 543;
        const fy = m >= 10 ? yBE + 1 : yBE;
        if (fiscalYear && String(fy) !== String(fiscalYear)) return false;
        if (calendarYear && String(yBE) !== String(calendarYear)) return false;
        if (selMonthNum && m !== selMonthNum) return false;
        return true;
      });
      if (!matchedTime) return false;
    }

    // 3. ปุ่มกรองด่วน
    if (STATE.regQuickFilter === 'HIGH_RISK' && !isRegHighRisk(p.risk)) return false;
    if (STATE.regQuickFilter === 'TEEN' && !(Number(p.age) > 0 && Number(p.age) < 20)) return false;
    if (STATE.regQuickFilter === 'ANC12W' && !p.anc1Date) return false;
    if (STATE.regQuickFilter === 'TODAY') {
      const hasToday = getRegPatientAllVisitDates(p).some(v => v.iso === todayIso);
      if (!hasToday) return false;
    }

    return true;
  });

  // เรียงจากใหม่ไปเก่า (ลำดับมากไปน้อย / แถวล่าสุดขึ้นก่อน)
  filtered.sort((a, b) => (Number(b.no) || b.rowIndex) - (Number(a.no) || a.rowIndex));
  STATE.regFiltered = filtered;
  STATE.regRenderLimit = 40;
  renderRegTable();
}

function loadMoreRegTable() {
  STATE.regRenderLimit = (STATE.regRenderLimit || 40) + 40;
  renderRegTable();
}

function renderRegTable() {
  const tbody = document.getElementById('reg-table-body');
  const countEl = document.getElementById('reg-table-count');
  if (!tbody) return;

  if (countEl) countEl.textContent = `${STATE.regFiltered.length} รายการ`;

  if (STATE.regFiltered.length === 0) {
    const totalAll = STATE.regPatients.length;
    if (totalAll > 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="text-center py-6 px-4 space-y-2">
        <p class="text-sm text-slate-500">ไม่พบรายชื่อในช่วงเวลาที่กรองอยู่ (มีทั้งหมด <strong>${totalAll}</strong> รายในทะเบียน)</p>
        <button type="button" onclick="resetRegFilters()"
          class="min-h-[40px] px-4 rounded-xl bg-medical-600 hover:bg-medical-700 text-white text-xs sm:text-sm font-bold shadow-xs">
          🔓 แสดงทะเบียนทั้งหมด (${totalAll} ราย)
        </button>
      </td></tr>`;
    } else {
      tbody.innerHTML = `<tr><td colspan="6" class="text-center py-8 text-slate-400">ไม่พบรายชื่อในทะเบียน</td></tr>`;
    }
    return;
  }

  const limit = STATE.regRenderLimit || 40;
  const visibleRows = STATE.regFiltered.slice(0, limit);
  const remaining = STATE.regFiltered.length - visibleRows.length;

  const rowsHtml = visibleRows.map(p => {
    const highRisk = isRegHighRisk(p.risk);
    const visitsCount = getRegPatientAllVisitDates(p).length;
    const riskBadge = highRisk
      ? `<span class="inline-block px-2 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-700">${escapeHtml(p.risk)}</span>`
      : `<span class="inline-block px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700">ปกติ</span>`;

    // ตรวจสอบว่าคุณแม่รายนี้คลอดและเข้าสู่ระบบเยี่ยมหลังคลอดแล้วหรือยัง (เชื่อมโยง 2 ทาง)
    const linkedPp = findLinkedPostpartumForAnc(p);
    const ppDoneCount = linkedPp ? [linkedPp.visit1Date, linkedPp.visit2Date, linkedPp.visit3Date].filter(Boolean).length : 0;
    const ppStatusBadge = linkedPp
      ? `<span class="inline-block ml-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">👶 คลอดแล้ว (เยี่ยม ${ppDoneCount}/3)</span>`
      : '';
    const ppActionBtn = linkedPp
      ? `<button type="button" onclick="openPostpartumEditModal(${linkedPp.rowIndex})" title="ดู/บันทึกเยี่ยมหลังคลอด 3 ครั้ง"
          class="min-h-[36px] px-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold mr-1">
          👶 เยี่ยม ${ppDoneCount}/3
        </button>`
      : `<button type="button" onclick="transferAncToPostpartum(${p.rowIndex})" title="บันทึกคลอด & ส่งต่อเยี่ยมหลังคลอด 3 ครั้ง"
          class="min-h-[36px] px-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-bold mr-1">
          👶 คลอด
        </button>`;

    // คำนวณอายุครรภ์ปัจจุบัน (GA) และกำหนดคลอด 40 wk (EDC) จากวันครบ 37 wk
    let eddCellHtml = '-';
    if (p.edd37wk) {
      const ga37Iso = regDateToIso(p.edd37wk);
      const ga37Date = parseFlexibleDate(ga37Iso);
      if (ga37Date) {
        const edcDate = new Date(ga37Date.getTime());
        edcDate.setDate(edcDate.getDate() + 21); // 37 wk + 21 วัน = 40 wk (EDC)
        const lmpEst = new Date(ga37Date.getTime());
        lmpEst.setDate(lmpEst.getDate() - 259);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const diffD = Math.round((today.getTime() - lmpEst.getTime()) / (1000 * 60 * 60 * 24));
        const gaLabel = (!linkedPp && diffD >= 0 && diffD <= 300)
          ? `<div class="text-[11px] font-bold text-medical-700">GA ${Math.floor(diffD / 7)}+${diffD % 7} wk</div>`
          : '';
        eddCellHtml = `
          <div class="font-semibold text-slate-800">${formatThaiDate(ga37Iso)}</div>
          <div class="text-[11px] text-slate-500">EDC: ${formatThaiDate(toISODate(edcDate))}</div>
          ${gaLabel}
        `;
      }
    }

    return `
      <tr class="hover:bg-medical-50/40 transition">
        <td class="py-2.5 px-2.5 text-center font-bold text-slate-600">${escapeHtml(String(p.no || '-'))}</td>
        <td class="py-2.5 px-3">
          <div class="font-bold text-slate-800 flex items-center flex-wrap gap-1">${escapeHtml(p.name)}${ppStatusBadge}</div>
          <div class="text-xs text-slate-500">HN: ${escapeHtml(p.hn || '-')} • ตรวจแล้ว ${visitsCount} รอบ${p.note ? ' • ' + escapeHtml(p.note) : ''}</div>
        </td>
        <td class="py-2.5 px-2 text-center font-semibold text-slate-700">${escapeHtml(String(p.age || '-'))}</td>
        <td class="py-2.5 px-3">${riskBadge}</td>
        <td class="py-2.5 px-2.5 text-xs text-slate-700">${eddCellHtml}</td>
        <td class="py-2.5 px-3 text-center whitespace-nowrap">
          <button type="button" onclick="openRegEditModal(${p.rowIndex})"
            class="min-h-[36px] px-2.5 rounded-lg bg-medical-50 hover:bg-medical-100 text-medical-700 border border-medical-200 text-xs font-bold mr-1">
            ✏️ แก้ไข
          </button>
          ${ppActionBtn}
          <button type="button" onclick="printRegPatientRow(${p.rowIndex})"
            class="min-h-[36px] px-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 text-xs font-semibold">
            🖨️
          </button>
        </td>
      </tr>
    `;
  }).join('');

  const loadMoreRow = remaining > 0
    ? `<tr><td colspan="6" class="py-3 text-center bg-slate-50">
        <button type="button" onclick="loadMoreRegTable()"
          class="min-h-[42px] px-5 rounded-xl bg-white hover:bg-medical-50 text-medical-700 border border-medical-300 text-xs sm:text-sm font-bold shadow-xs">
          ⬇️ แสดงเพิ่มเติม (+${Math.min(40, remaining)} จากอีก ${remaining} รายการ)
        </button>
      </td></tr>`
    : '';

  tbody.innerHTML = rowsHtml + loadMoreRow;
}

function exportRegPatientsCSV() {
  if (!STATE.regFiltered.length) {
    showToast('ไม่มีข้อมูลทะเบียนสำหรับส่งออก', 'info');
    return;
  }
  const headers = [
    'ลำดับ', 'ชื่อ-สกุล', 'HN', 'อายุ', 'สิทธิ', 'G', 'T', 'P', 'A', 'L', 'LastYear',
    'ภาวะเสี่ยง', 'ครบ 37 wk',
    'ANC1_วันที่', 'ANC1_กิจกรรม', 'ANC1_นัด',
    'ANC2_วันที่', 'ANC2_กิจกรรม', 'ANC2_นัด',
    'ANC3_วันที่', 'ANC3_กิจกรรม', 'ANC3_นัด',
    'ANC4_วันที่', 'ANC4_กิจกรรม', 'ANC4_นัด',
    'ANC5_วันที่', 'ANC5_กิจกรรม', 'ANC5_นัด',
    'ANC6_วันที่', 'ANC6_กิจกรรม', 'ANC6_นัด',
    'ANC7_วันที่', 'ANC7_กิจกรรม', 'ANC7_นัด',
    'ANC8_วันที่', 'ANC8_กิจกรรม', 'ANC8_นัด',
    'หมายเหตุ'
  ];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = STATE.regFiltered.map(p => [
    p.no, p.name, p.hn, p.age, p.privilege, p.gravida, p.term, p.preterm, p.abortion, p.living, p.lastYear,
    p.risk, p.edd37wk,
    p.anc1Date, p.anc1Activity, p.anc1Appoint,
    p.anc2Date, p.anc2Activity, p.anc2Appoint,
    p.anc3Date, p.anc3Activity, p.anc3Appoint,
    p.anc4Date, p.anc4Activity, p.anc4Appoint,
    p.anc5Date, p.anc5Activity, p.anc5Appoint,
    p.anc6Date, p.anc6Activity, p.anc6Appoint,
    p.anc7Date, p.anc7Activity, p.anc7Appoint,
    p.anc8Date, p.anc8Activity, p.anc8Appoint,
    p.note
  ].map(esc).join(','));

  const csv = '\uFEFF' + [headers.map(esc).join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ANC_Registry_NonSila_${toISODate(new Date())}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('ส่งออกไฟล์ทะเบียน CSV เรียบร้อยแล้ว', 'success');
}

// ----------------------------------------------------------------------------
// 11.3 Modal บันทึก/แก้ไขทะเบียน ANC 8 ครั้ง (หลายรอบ + คำนวณศุกร์อัตโนมัติ)
// ----------------------------------------------------------------------------
function buildRegVisitsUI() {
  const container = document.getElementById('reg-visits-container');
  if (!container) return;

  container.innerHTML = REG_ANC_CONFIG.map(cfg => {
    const chipsHtml = cfg.chips.map(ch => `
      <button type="button" onclick="toggleRegActivityChip(${cfg.idx}, '${ch.replace(/'/g, "\\'")}', this)"
        class="reg-chip-item px-2.5 py-1 rounded-full text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200 hover:bg-medical-50 transition">
        ${escapeHtml(ch)}
      </button>
    `).join('');

    return `
      <div class="bg-white border border-slate-200 rounded-xl p-3.5 space-y-2.5">
        <div class="flex items-center justify-between gap-2 flex-wrap border-b border-slate-100 pb-2">
          <h4 class="font-display font-bold text-sm text-medical-800">🩺 ${escapeHtml(cfg.title)}</h4>
          <span class="text-xs text-slate-500">คำนวณนัดอัตโนมัติ: วันศุกร์อีก +${cfg.nextWeeks} สัปดาห์</span>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div class="space-y-1.5">
            <div class="flex items-center justify-between">
              <label for="reg-anc${cfg.idx}-date" class="text-xs font-semibold text-slate-600">วันที่มารับบริการ (รอบที่ 1)</label>
              <button type="button" onclick="addRegExtraVisitDate(${cfg.idx})"
                class="text-xs font-bold text-medical-700 hover:underline">
                + เพิ่มรอบที่มา
              </button>
            </div>
            <input id="reg-anc${cfg.idx}-date" type="date" onchange="autoCalcRegNextAppointment(${cfg.idx})"
              class="w-full min-h-[42px] px-3 py-1.5 rounded-xl border border-slate-300 bg-white outline-none" />
            <div id="reg-anc${cfg.idx}-extra-dates" class="space-y-1.5"></div>
          </div>
          <div>
            <label for="reg-anc${cfg.idx}-appoint" class="block text-xs font-semibold text-slate-600 mb-1.5">วันนัดหมายครั้งถัดไป (วันศุกร์)</label>
            <input id="reg-anc${cfg.idx}-appoint" type="date"
              class="w-full min-h-[42px] px-3 py-1.5 rounded-xl border border-slate-300 bg-white outline-none" />
          </div>
        </div>
        <div class="space-y-1.5">
          <div class="flex flex-wrap gap-1.5" id="reg-anc${cfg.idx}-chips">${chipsHtml}</div>
          <input id="reg-anc${cfg.idx}-act" type="text" placeholder="กิจกรรม / การให้บริการ..."
            class="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-300 bg-slate-50 text-sm outline-none focus:bg-white focus:border-medical-500" />
        </div>
      </div>
    `;
  }).join('');
}

function addRegExtraVisitDate(visitIdx, presetIso = '') {
  const wrap = document.getElementById(`reg-anc${visitIdx}-extra-dates`);
  if (!wrap) return;
  const roundNum = wrap.children.length + 2;
  const row = document.createElement('div');
  row.className = 'flex items-center gap-1.5';
  row.innerHTML = `
    <span class="text-xs text-slate-500 shrink-0">รอบ ${roundNum}:</span>
    <input type="date" value="${escapeHtml(presetIso)}" onchange="autoCalcRegNextAppointment(${visitIdx})"
      class="reg-extra-date-input flex-1 min-h-[38px] px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-sm outline-none" />
    <button type="button" onclick="this.parentElement.remove(); autoCalcRegNextAppointment(${visitIdx});"
      class="min-h-[36px] px-2 rounded-lg bg-rose-50 text-rose-600 border border-rose-200 text-xs font-bold">✕</button>
  `;
  wrap.appendChild(row);
}

function setRegVisitDatesUI(visitIdx, rawDateStr) {
  const mainInput = document.getElementById(`reg-anc${visitIdx}-date`);
  const extraWrap = document.getElementById(`reg-anc${visitIdx}-extra-dates`);
  if (!mainInput || !extraWrap) return;
  extraWrap.innerHTML = '';

  const dates = parseRegMultiDates(rawDateStr).map(regDateToIso).filter(Boolean);
  mainInput.value = dates[0] || '';
  for (let k = 1; k < dates.length; k++) {
    addRegExtraVisitDate(visitIdx, dates[k]);
  }
}

function getRegVisitDatesValue(visitIdx) {
  const mainVal = ((document.getElementById(`reg-anc${visitIdx}-date`) || {}).value || '').trim();
  const extraWrap = document.getElementById(`reg-anc${visitIdx}-extra-dates`);
  const list = [];
  if (mainVal) list.push(mainVal);
  if (extraWrap) {
    extraWrap.querySelectorAll('.reg-extra-date-input').forEach(inp => {
      const v = (inp.value || '').trim();
      if (v) list.push(v);
    });
  }
  return list.join(', ');
}

function calcRegFridayInTargetWeek(visitDateStr, weeksToAdd) {
  const base = parseFlexibleDate(visitDateStr);
  if (!base) return null;
  const target = new Date(base.getTime());
  target.setDate(target.getDate() + (weeksToAdd * 7));
  // ปรับเป็นวันศุกร์ของสัปดาห์นั้น (getDay(): 0=อา, 5=ศ)
  const diffToFriday = 5 - target.getDay();
  target.setDate(target.getDate() + diffToFriday);
  if (target <= base) {
    target.setDate(target.getDate() + 7);
  }
  return target;
}

function autoCalcRegNextAppointment(visitIdx) {
  const cfg = REG_ANC_CONFIG.find(c => c.idx === visitIdx);
  if (!cfg) return;
  const dates = parseRegMultiDates(getRegVisitDatesValue(visitIdx)).sort();
  if (dates.length === 0) return;
  const latestVisit = dates[dates.length - 1];
  const nextFriday = calcRegFridayInTargetWeek(latestVisit, cfg.nextWeeks);
  const apptEl = document.getElementById(`reg-anc${visitIdx}-appoint`);
  if (apptEl && nextFriday) {
    apptEl.value = toISODate(nextFriday);
  }
}

function toggleRegActivityChip(visitIdx, label, btnEl) {
  const inp = document.getElementById(`reg-anc${visitIdx}-act`);
  if (!inp) return;
  const items = inp.value.split(',').map(s => s.trim()).filter(Boolean);
  const pos = items.indexOf(label);
  if (pos >= 0) {
    items.splice(pos, 1);
    if (btnEl) btnEl.classList.remove('active');
  } else {
    items.push(label);
    if (btnEl) btnEl.classList.add('active');
  }
  inp.value = items.join(', ');
}

function syncRegActivityChipsState(visitIdx) {
  const inp = document.getElementById(`reg-anc${visitIdx}-act`);
  const wrap = document.getElementById(`reg-anc${visitIdx}-chips`);
  if (!inp || !wrap) return;
  const items = inp.value.split(',').map(s => s.trim()).filter(Boolean);
  wrap.querySelectorAll('.reg-chip-item').forEach(btn => {
    const txt = btn.textContent.trim();
    btn.classList.toggle('active', items.includes(txt));
  });
}

function appendRegRiskTag(tag) {
  const chk = document.getElementById('reg-chk-risk');
  const box = document.getElementById('reg-risk-box');
  const inp = document.getElementById('reg-risk-text');
  if (chk) chk.checked = true;
  if (box) box.classList.remove('hidden');
  if (!inp) return;
  const cur = inp.value.split(',').map(s => s.trim()).filter(Boolean);
  if (!cur.includes(tag)) cur.push(tag);
  inp.value = cur.join(', ');
}

function handleRegQuickSearch() {
  const q = ((document.getElementById('reg-quick-search-input') || {}).value || '').trim().toLowerCase();
  const box = document.getElementById('reg-quick-search-results');
  if (!box) return;
  if (!q) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  const matches = STATE.regPatients
    .filter(p => `${p.name || ''} ${p.hn || ''}`.toLowerCase().includes(q))
    .slice(0, 8);

  if (matches.length === 0) {
    box.innerHTML = `<div class="p-3 text-xs text-slate-400">ไม่พบรายชื่อเดิม — สามารถกรอกข้อมูลด้านล่างเพื่อลงทะเบียนรายใหม่ได้เลย</div>`;
  } else {
    box.innerHTML = matches.map(p => `
      <button type="button" onclick="selectRegExistingPatient(${p.rowIndex})"
        class="w-full text-left px-3.5 py-2.5 hover:bg-medical-50 transition flex items-center justify-between gap-2">
        <div>
          <p class="font-bold text-sm text-slate-800">${escapeHtml(p.name)}</p>
          <p class="text-xs text-slate-500">HN: ${escapeHtml(p.hn || '-')} • อายุ ${escapeHtml(String(p.age || '-'))} ปี</p>
        </div>
        <span class="text-xs font-bold text-medical-700 shrink-0">เลือกรายนี้ →</span>
      </button>
    `).join('');
  }
  box.classList.remove('hidden');
}

function setRegModalModeUI(isEdit, patient) {
  const badge = document.getElementById('reg-mode-badge');
  const desc = document.getElementById('reg-mode-desc');
  const switchBtn = document.getElementById('reg-switch-new-btn');
  const printBtn = document.getElementById('reg-modal-print-btn');
  const title = document.getElementById('reg-modal-title');

  if (isEdit && patient) {
    if (title) title.textContent = `✏️ อัปเดตข้อมูลรายเก่า: ${patient.name} (HN: ${patient.hn || '-'})`;
    if (badge) {
      badge.textContent = '🔄 รายเก่า (อัปเดตแถวเดิม ไม่ซ้ำ)';
      badge.className = 'px-2.5 py-0.5 rounded-full text-xs font-bold bg-sky-600 text-white';
    }
    if (desc) desc.textContent = `กำลังแก้ไขข้อมูลลำดับที่ ${patient.no || '-'} — บันทึกครั้งถัดไปหรือเพิ่มรอบที่มาได้เลย`;
    if (switchBtn) switchBtn.classList.remove('hidden');
    if (printBtn) printBtn.classList.remove('hidden');
  } else {
    if (title) title.textContent = '📝 กรอกข้อมูลผู้มารับบริการ (รายเก่า / รายใหม่)';
    if (badge) {
      badge.textContent = '✨ รายใหม่ (ลงทะเบียนใหม่)';
      badge.className = 'px-2.5 py-0.5 rounded-full text-xs font-bold bg-medical-600 text-white';
    }
    if (desc) desc.textContent = 'ค้นหารายเก่าด้วย HN/ชื่อด้านล่าง หรือกรอกข้อมูลเพื่อลงทะเบียนรายใหม่';
    if (switchBtn) switchBtn.classList.add('hidden');
    if (printBtn) printBtn.classList.add('hidden');
  }
}

function resetRegFormFields() {
  const form = document.getElementById('reg-edit-form');
  if (form) form.reset();
  document.getElementById('reg-edit-row-index').value = '';
  document.getElementById('reg-privilege').value = 'บัตรทอง (UC)';
  const lmpEl = document.getElementById('reg-lmp');
  const edcEl = document.getElementById('reg-edc');
  const gaBox = document.getElementById('reg-ga-summary');
  if (lmpEl) lmpEl.value = '';
  if (edcEl) edcEl.value = '';
  if (gaBox) gaBox.classList.add('hidden');
  document.getElementById('reg-chk-risk').checked = false;
  document.getElementById('reg-risk-box').classList.add('hidden');
  document.getElementById('reg-risk-text').value = '';
  const qs = document.getElementById('reg-quick-search-input');
  const qr = document.getElementById('reg-quick-search-results');
  if (qs) qs.value = '';
  if (qr) qr.classList.add('hidden');

  for (let i = 1; i <= 8; i++) {
    setRegVisitDatesUI(i, '');
    const act = document.getElementById(`reg-anc${i}-act`);
    const app = document.getElementById(`reg-anc${i}-appoint`);
    if (act) act.value = '';
    if (app) app.value = '';
    syncRegActivityChipsState(i);
  }
}

function openRegPatientModal() {
  STATE.regCurrentPatient = null;
  resetRegFormFields();
  setRegModalModeUI(false, null);
  document.getElementById('reg-edit-modal').classList.remove('hidden');
}

function selectRegExistingPatient(rowIndex) {
  const qr = document.getElementById('reg-quick-search-results');
  if (qr) qr.classList.add('hidden');
  openRegEditModal(rowIndex);
}

function switchRegModalToNewMode() {
  const keepHn = document.getElementById('reg-hn').value;
  const keepName = document.getElementById('reg-name').value;
  const keepAge = document.getElementById('reg-age').value;
  const keepPriv = document.getElementById('reg-privilege').value;
  STATE.regCurrentPatient = null;
  resetRegFormFields();
  document.getElementById('reg-hn').value = keepHn;
  document.getElementById('reg-name').value = keepName;
  document.getElementById('reg-age').value = keepAge;
  document.getElementById('reg-privilege').value = keepPriv || 'บัตรทอง (UC)';
  setRegModalModeUI(false, null);
  showToast('สลับเป็นโหมดลงทะเบียนครรภ์ใหม่แล้ว (จะสร้างแถวใหม่ในทะเบียน)', 'info');
}

function openRegEditModal(rowIndex) {
  const p = STATE.regPatients.find(item => Number(item.rowIndex) === Number(rowIndex));
  if (!p) {
    showToast('ไม่พบข้อมูลผู้รับบริการรายนี้', 'error');
    return;
  }
  STATE.regCurrentPatient = p;
  resetRegFormFields();
  document.getElementById('reg-edit-row-index').value = p.rowIndex;
  document.getElementById('reg-hn').value = p.hn || '';
  document.getElementById('reg-name').value = p.name || '';
  document.getElementById('reg-age').value = p.age || '';
  document.getElementById('reg-privilege').value = p.privilege || 'บัตรทอง (UC)';
  document.getElementById('reg-edd37').value = regDateToIso(p.edd37wk);
  syncRegPregnancyDates('edd37');
  document.getElementById('reg-g').value = p.gravida || '';
  document.getElementById('reg-t').value = p.term || '';
  document.getElementById('reg-p').value = p.preterm || '';
  document.getElementById('reg-a').value = p.abortion || '';
  document.getElementById('reg-l').value = p.living || '';
  document.getElementById('reg-last-year').value = p.lastYear || '';
  document.getElementById('reg-note').value = p.note || '';

  const highRisk = isRegHighRisk(p.risk);
  document.getElementById('reg-chk-risk').checked = highRisk;
  document.getElementById('reg-risk-box').classList.toggle('hidden', !highRisk);
  document.getElementById('reg-risk-text').value = highRisk ? p.risk : '';

  for (let i = 1; i <= 8; i++) {
    setRegVisitDatesUI(i, p[`anc${i}Date`]);
    const act = document.getElementById(`reg-anc${i}-act`);
    const app = document.getElementById(`reg-anc${i}-appoint`);
    if (act) act.value = p[`anc${i}Activity`] || '';
    if (app) app.value = regDateToIso(p[`anc${i}Appoint`]);
    syncRegActivityChipsState(i);
  }

  setRegModalModeUI(true, p);
  document.getElementById('reg-edit-modal').classList.remove('hidden');
}

function closeRegPatientModal() {
  STATE.pendingProactiveTransfer = null;
  document.getElementById('reg-edit-modal').classList.add('hidden');
}

async function handleRegFormSubmit(e) {
  e.preventDefault();
  const rowIndex = document.getElementById('reg-edit-row-index').value.trim();
  const hasRisk = document.getElementById('reg-chk-risk').checked;
  const riskText = document.getElementById('reg-risk-text').value.trim();

  const formData = {
    rowIndex: rowIndex ? parseInt(rowIndex, 10) : null,
    hn: document.getElementById('reg-hn').value.trim(),
    name: document.getElementById('reg-name').value.trim(),
    age: document.getElementById('reg-age').value.trim(),
    privilege: document.getElementById('reg-privilege').value.trim() || 'บัตรทอง (UC)',
    edd37wk: document.getElementById('reg-edd37').value.trim(),
    gravida: document.getElementById('reg-g').value.trim(),
    term: document.getElementById('reg-t').value.trim(),
    preterm: document.getElementById('reg-p').value.trim(),
    abortion: document.getElementById('reg-a').value.trim(),
    living: document.getElementById('reg-l').value.trim(),
    lastYear: document.getElementById('reg-last-year').value.trim(),
    risk: hasRisk ? (riskText || 'มีภาวะเสี่ยง') : 'ปกติ (ไม่มีความเสี่ยง)',
    note: document.getElementById('reg-note').value.trim()
  };

  for (let i = 1; i <= 8; i++) {
    formData[`anc${i}Date`] = getRegVisitDatesValue(i);
    formData[`anc${i}Activity`] = (document.getElementById(`reg-anc${i}-act`) || {}).value?.trim() || '';
    formData[`anc${i}Appoint`] = (document.getElementById(`reg-anc${i}-appoint`) || {}).value?.trim() || '';
  }

  const action = rowIndex ? 'updateRegistryPatient' : 'addRegistryPatient';
  showLoading(true);
  try {
    let res;
    if (STATE.isDemoMode) {
      res = { status: 'ok', message: 'บันทึกข้อมูลเรียบร้อยแล้ว (Demo Mode)' };
    } else {
      res = await callBackend({
        action,
        nurseUserId: STATE.userId,
        nursePin: STATE.nursePin || '',
        formData
      });
    }

    if (res.status === 'ok') {
      const pendingCase = STATE.pendingProactiveTransfer;
      closeRegPatientModal();

      // หากมาจากการกด "✨ รับเข้าทะเบียน ANC 8 ครั้ง" จากแท็บ อสม./Fast Track ให้ปิดสถานะเคสต้นทางให้อัตโนมัติ
      if (pendingCase && pendingCase.caseId && !STATE.isDemoMode) {
        try {
          await callBackend({
            action: 'confirmFirstANC',
            caseId: pendingCase.caseId,
            gaWeeksActual: pendingCase.gaWeeks || 10,
            gaDaysActual: pendingCase.gaDays || 0,
            nurseUserId: STATE.userId,
            nursePin: STATE.nursePin || '',
            nurseName: STATE.displayName
          });
          await loadNurseCases();
        } catch (syncErr) {
          console.warn('Auto-close proactive case warning:', syncErr);
        }
      }

      showToast(`✅ ${res.message || 'บันทึกข้อมูลเรียบร้อยแล้ว'}${pendingCase ? ' และอัปเดตสถานะเคส อสม. เรียบร้อย' : ''}`, 'success');
      await Promise.all([loadRegDashboardStats(), loadRegPatients(true)]);
    } else {
      showToast(res.message || 'ไม่สามารถบันทึกข้อมูลได้', 'error');
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    showLoading(false);
  }
}

// ----------------------------------------------------------------------------
// 11.4 สะพานเชื่อม 1 คลิก: ส่งต่อเคส อสม. / Fast Track เข้าทะเบียน ANC 8 ครั้ง
// ----------------------------------------------------------------------------
function transferProactiveCaseToRegistry(cacheIdx) {
  const c = STATE.nurseCasesCache[cacheIdx];
  if (!c) return;

  openRegPatientModal();
  const rawW = Number.isFinite(Number(c.gaWeeks)) && c.gaWeeks !== null && c.gaWeeks !== '' ? Number(c.gaWeeks) : 10;
  const rawD = Number.isFinite(Number(c.gaDays)) && c.gaDays !== null && c.gaDays !== '' ? Number(c.gaDays) : 0;
  STATE.pendingProactiveTransfer = {
    caseId: c.caseId,
    gaWeeks: Math.max(1, Math.min(42, rawW)),
    gaDays: Math.max(0, Math.min(6, rawD))
  };
  document.getElementById('reg-name').value = c.patientName || '';
  if (c.lmpDate) {
    const lmpIso = regDateToIso(c.lmpDate);
    if (lmpIso) {
      document.getElementById('reg-lmp').value = lmpIso;
      syncRegPregnancyDates('lmp');
    }
  }
  const noteParts = [];
  if (c.village) noteParts.push(c.village);
  if (c.appointmentPlace) noteParts.push(c.appointmentPlace);
  if (c.caseId) noteParts.push(`Ref: ${c.caseId}`);
  document.getElementById('reg-note').value = noteParts.join(' | ');

  if (c.riskFactors && String(c.riskFactors).trim() !== '' && !String(c.riskFactors).includes('ไม่มี')) {
    document.getElementById('reg-chk-risk').checked = true;
    document.getElementById('reg-risk-box').classList.remove('hidden');
    document.getElementById('reg-risk-text').value = String(c.riskFactors).trim();
  }

  // เติมวันที่มารับบริการวันนี้ลง ANC ครั้งที่ 1 พร้อมคำนวณวันนัดศุกร์อัตโนมัติ
  const todayIso = toISODate(new Date());
  setRegVisitDatesUI(1, todayIso);
  autoCalcRegNextAppointment(1);

  showToast(`ดึงข้อมูล "${c.patientName}" เข้าฟอร์มทะเบียน ANC 8 ครั้งแล้ว กรุณาระบุ HN และตรวจสอบก่อนบันทึก`, 'info');
}

// ----------------------------------------------------------------------------
// 11.5 พิมพ์ใบประวัติ ANC 8 ครั้ง (A4)
// ----------------------------------------------------------------------------
function printRegPatientRow(rowIndex) {
  const p = STATE.regPatients.find(item => Number(item.rowIndex) === Number(rowIndex));
  if (!p) return;
  populateRegPrintArea(p);
  triggerRegPrint();
}

function printCurrentRegPatient() {
  if (!STATE.regCurrentPatient) return;
  populateRegPrintArea(STATE.regCurrentPatient);
  triggerRegPrint();
}

function populateRegPrintArea(p) {
  const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val || '-'; };
  setTxt('rp-name', p.name);
  setTxt('rp-hn', p.hn);
  setTxt('rp-age', p.age);
  setTxt('rp-priv', p.privilege);
  setTxt('rp-edd', p.edd37wk ? formatThaiDate(regDateToIso(p.edd37wk)) : '-');
  setTxt('rp-risk', p.risk || 'ปกติ');
  setTxt('rp-gtpal', `G${p.gravida || '-'} T${p.term || '-'} P${p.preterm || '-'} A${p.abortion || '-'} L${p.living || '-'}`);
  setTxt('rp-last', p.lastYear || '-');
  setTxt('rp-note', p.note || '-');

  const tbody = document.getElementById('rp-visits-body');
  if (!tbody) return;
  tbody.innerHTML = REG_ANC_CONFIG.map(cfg => {
    const dates = parseRegMultiDates(p[`anc${cfg.idx}Date`]).map(d => {
      const iso = regDateToIso(d);
      return iso ? formatThaiDate(iso) : d;
    }).join('<br>');
    const act = escapeHtml(p[`anc${cfg.idx}Activity`] || '-');
    const appIso = regDateToIso(p[`anc${cfg.idx}Appoint`]);
    const app = appIso ? formatThaiDate(appIso) : '-';
    return `
      <tr>
        <td style="border:1px solid #64748b; padding:4px; text-align:center;">${cfg.idx}</td>
        <td style="border:1px solid #64748b; padding:4px;">${escapeHtml(cfg.shortTitle)}</td>
        <td style="border:1px solid #64748b; padding:4px; text-align:center;">${dates || '-'}</td>
        <td style="border:1px solid #64748b; padding:4px;">${act}</td>
        <td style="border:1px solid #64748b; padding:4px; text-align:center;">${app}</td>
      </tr>
    `;
  }).join('');
}

function triggerRegPrint() {
  if (typeof liff !== 'undefined' && liff.isInClient && liff.isInClient()) {
    showToast('หากพิมพ์จากในแอป LINE ไม่ได้ กรุณากดปุ่มมุมขวาบน "เปิดในเบราว์เซอร์เริ่มต้น (Chrome/Safari)" เพื่อสั่งพิมพ์ A4', 'info');
  }
  window.print();
}


// ============================================================================
// 12. POSTPARTUM CARE MODULE (ระบบเยี่ยมหลังคลอด 3 ครั้ง + สิทธิ์ รพ.สต. / อสม. / คุณแม่)
// ============================================================================

const NONSILA_PCU_VILLAGES = [
  // รพ.สต.โนนแดง (04480) - ต.โนนแดง
  { moo: '01', name: 'โนนแดงใหญ่', tambon: 'โนนแดง', pcuCode: '04480', pcu: 'รพ.สต.โนนแดง' },
  { moo: '02', name: 'โนนแดงน้อย', tambon: 'โนนแดง', pcuCode: '04480', pcu: 'รพ.สต.โนนแดง' },
  { moo: '03', name: 'หนองทุ่ม', tambon: 'โนนแดง', pcuCode: '04480', pcu: 'รพ.สต.โนนแดง' },
  { moo: '04', name: 'โนนรัง', tambon: 'โนนแดง', pcuCode: '04480', pcu: 'รพ.สต.โนนแดง' },
  { moo: '05', name: 'หนองหว้า', tambon: 'โนนแดง', pcuCode: '04480', pcu: 'รพ.สต.โนนแดง' },
  { moo: '06', name: 'สระบัว', tambon: 'โนนแดง', pcuCode: '04480', pcu: 'รพ.สต.โนนแดง' },
  { moo: '07', name: 'ดู่น้อย', tambon: 'โนนแดง', pcuCode: '04480', pcu: 'รพ.สต.โนนแดง' },
  // รพ.สต.โนนศิลา (04475) - ต.โนนศิลา
  { moo: '01', name: 'โนนศิลา', tambon: 'โนนศิลา', pcuCode: '04475', pcu: 'รพ.สต.โนนศิลา' },
  { moo: '02', name: 'เหล่าโนนคูณ', tambon: 'โนนศิลา', pcuCode: '04475', pcu: 'รพ.สต.โนนศิลา' },
  { moo: '03', name: 'นานิคม', tambon: 'โนนศิลา', pcuCode: '04475', pcu: 'รพ.สต.โนนศิลา' },
  { moo: '04', name: 'ขอนสัก', tambon: 'โนนศิลา', pcuCode: '04475', pcu: 'รพ.สต.โนนศิลา' },
  { moo: '05', name: 'ตอประดู่', tambon: 'โนนศิลา', pcuCode: '04475', pcu: 'รพ.สต.โนนศิลา' },
  { moo: '06', name: 'ระหอกโพธิ์', tambon: 'โนนศิลา', pcuCode: '04475', pcu: 'รพ.สต.โนนศิลา' },
  { moo: '07', name: 'หลุบคา', tambon: 'โนนศิลา', pcuCode: '04475', pcu: 'รพ.สต.โนนศิลา' },
  // รพ.สต.บ้านวังยาว (04476) - ต.บ้านหัน
  { moo: '05', name: 'วังยาว', tambon: 'บ้านหัน', pcuCode: '04476', pcu: 'รพ.สต.บ้านวังยาว' },
  { moo: '06', name: 'หนองขี้เห็น', tambon: 'บ้านหัน', pcuCode: '04476', pcu: 'รพ.สต.บ้านวังยาว' },
  { moo: '08', name: 'หนองน้ำขุ่นเหนือ', tambon: 'บ้านหัน', pcuCode: '04476', pcu: 'รพ.สต.บ้านวังยาว' },
  { moo: '09', name: 'หนองน้ำขุ่นใต้', tambon: 'บ้านหัน', pcuCode: '04476', pcu: 'รพ.สต.บ้านวังยาว' },
  { moo: '10', name: 'หนองแวง', tambon: 'บ้านหัน', pcuCode: '04476', pcu: 'รพ.สต.บ้านวังยาว' },
  { moo: '14', name: 'กุดหลง', tambon: 'บ้านหัน', pcuCode: '04476', pcu: 'รพ.สต.บ้านวังยาว' },
  { moo: '16', name: 'หนองน้ำขุ่นเหนือ', tambon: 'บ้านหัน', pcuCode: '04476', pcu: 'รพ.สต.บ้านวังยาว' },
  // รพ.สต.บ้านหัน (04477) - ต.บ้านหัน
  { moo: '01', name: 'หัน', tambon: 'บ้านหัน', pcuCode: '04477', pcu: 'รพ.สต.บ้านหัน' },
  { moo: '02', name: 'ถนนงาม', tambon: 'บ้านหัน', pcuCode: '04477', pcu: 'รพ.สต.บ้านหัน' },
  { moo: '03', name: 'หนองไฮ', tambon: 'บ้านหัน', pcuCode: '04477', pcu: 'รพ.สต.บ้านหัน' },
  { moo: '04', name: 'ห้วยแคน', tambon: 'บ้านหัน', pcuCode: '04477', pcu: 'รพ.สต.บ้านหัน' },
  { moo: '07', name: 'ห้างข้าว', tambon: 'บ้านหัน', pcuCode: '04477', pcu: 'รพ.สต.บ้านหัน' },
  { moo: '11', name: 'หนองไฮน้อย', tambon: 'บ้านหัน', pcuCode: '04477', pcu: 'รพ.สต.บ้านหัน' },
  { moo: '12', name: 'หนองแวงน้อย', tambon: 'บ้านหัน', pcuCode: '04477', pcu: 'รพ.สต.บ้านหัน' },
  { moo: '13', name: 'หนองทุ่ม', tambon: 'บ้านหัน', pcuCode: '04477', pcu: 'รพ.สต.บ้านหัน' },
  { moo: '15', name: 'ดอนกู่', tambon: 'บ้านหัน', pcuCode: '04477', pcu: 'รพ.สต.บ้านหัน' },
  // รพ.สต.เปือยใหญ่ (04478) - ต.เปือยใหญ่
  { moo: '01', name: 'เปือยใหญ่', tambon: 'เปือยใหญ่', pcuCode: '04478', pcu: 'รพ.สต.เปือยใหญ่' },
  { moo: '02', name: 'เปือยใหญ่', tambon: 'เปือยใหญ่', pcuCode: '04478', pcu: 'รพ.สต.เปือยใหญ่' },
  { moo: '03', name: 'เก่าน้อย', tambon: 'เปือยใหญ่', pcuCode: '04478', pcu: 'รพ.สต.เปือยใหญ่' },
  { moo: '04', name: 'นาโพธิ์', tambon: 'เปือยใหญ่', pcuCode: '04478', pcu: 'รพ.สต.เปือยใหญ่' },
  { moo: '05', name: 'ชาด', tambon: 'เปือยใหญ่', pcuCode: '04478', pcu: 'รพ.สต.เปือยใหญ่' },
  { moo: '06', name: 'หัวฝาย', tambon: 'เปือยใหญ่', pcuCode: '04478', pcu: 'รพ.สต.เปือยใหญ่' },
  { moo: '07', name: 'หนองบ่อ', tambon: 'เปือยใหญ่', pcuCode: '04478', pcu: 'รพ.สต.เปือยใหญ่' },
  { moo: '08', name: 'สว่าง', tambon: 'เปือยใหญ่', pcuCode: '04478', pcu: 'รพ.สต.เปือยใหญ่' },
  // รพ.สต.หนองปลาหมอ (04479) - ต.หนองปลาหมอ
  { moo: '01', name: 'หนองกุง', tambon: 'หนองปลาหมอ', pcuCode: '04479', pcu: 'รพ.สต.หนองปลาหมอ' },
  { moo: '02', name: 'ศรีสง่า', tambon: 'หนองปลาหมอ', pcuCode: '04479', pcu: 'รพ.สต.หนองปลาหมอ' },
  { moo: '03', name: 'หนองกุง', tambon: 'หนองปลาหมอ', pcuCode: '04479', pcu: 'รพ.สต.หนองปลาหมอ' },
  { moo: '04', name: 'ห้วยเสียว', tambon: 'หนองปลาหมอ', pcuCode: '04479', pcu: 'รพ.สต.หนองปลาหมอ' },
  { moo: '05', name: 'ผักหวาน', tambon: 'หนองปลาหมอ', pcuCode: '04479', pcu: 'รพ.สต.หนองปลาหมอ' },
  { moo: '06', name: 'หนองปลาหมอ', tambon: 'หนองปลาหมอ', pcuCode: '04479', pcu: 'รพ.สต.หนองปลาหมอ' },
  { moo: '07', name: 'หนองปลาหมอ', tambon: 'หนองปลาหมอ', pcuCode: '04479', pcu: 'รพ.สต.หนองปลาหมอ' },
  { moo: '08', name: 'ผักหวาน', tambon: 'หนองปลาหมอ', pcuCode: '04479', pcu: 'รพ.สต.หนองปลาหมอ' }
];

function populateNonsilaVillageDatalist() {
  const dl = document.getElementById('nonsila-villages-list');
  if (!dl) return;
  dl.innerHTML = NONSILA_PCU_VILLAGES.map(v =>
    `<option value="ม.${v.moo} บ้าน${v.name} ต.${v.tambon} (${v.pcu})"></option>`
  ).join('');
}

function matchVillageToPcu(villageText, selectedPcu) {
  if (!selectedPcu) return true;
  const txt = String(villageText || '').trim();
  if (!txt) return false;
  if (txt.includes(selectedPcu)) return true;
  // จับคู่จากชื่อหมู่บ้านในเขตรับผิดชอบของ รพ.สต. นั้น
  return NONSILA_PCU_VILLAGES.some(v => v.pcu === selectedPcu && (txt.includes(v.name) || txt.includes(v.pcuCode)));
}

function bindPostpartumEvents() {
  populateNonsilaVillageDatalist();
  const searchEl = document.getElementById('pp-search-input');
  const pcuFilterEl = document.getElementById('pp-pcu-filter');
  const exportBtn = document.getElementById('pp-export-csv-btn');
  const refreshBtn = document.getElementById('pp-refresh-btn');
  const ppForm = document.getElementById('pp-edit-form');

  if (searchEl) searchEl.addEventListener('input', renderPostpartumList);
  if (pcuFilterEl) pcuFilterEl.addEventListener('change', renderPostpartumList);
  if (exportBtn) exportBtn.addEventListener('click', exportPostpartumCSV);
  if (refreshBtn) {
    refreshBtn.addEventListener('click', async () => {
      showLoading(true);
      try {
        await loadPostpartumCases();
        showToast('รีเฟรชข้อมูลเยี่ยมหลังคลอดเรียบร้อยแล้ว', 'success');
      } finally {
        showLoading(false);
      }
    });
  }
  if (ppForm) ppForm.addEventListener('submit', handlePostpartumSubmit);

  const ppHnInput = document.getElementById('pp-hn');
  if (ppHnInput) {
    ppHnInput.addEventListener('blur', () => {
      if (!document.getElementById('pp-row-index').value && ppHnInput.value.trim()) {
        lookupAncForPostpartumByHn(true);
      }
    });
    ppHnInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        lookupAncForPostpartumByHn(false);
      }
    });
  }

  document.querySelectorAll('.pp-filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      STATE.ppFilter = btn.getAttribute('data-pp-filter') || 'ALL';
      document.querySelectorAll('.pp-filter-btn').forEach(b => {
        const active = b === btn;
        b.className = active
          ? 'pp-filter-btn min-h-[38px] px-3 rounded-full text-xs font-bold bg-medical-600 text-white'
          : 'pp-filter-btn min-h-[38px] px-3 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200';
      });
      renderPostpartumList();
    });
  });

  // ฝั่ง อสม. เยี่ยมบ้านหลังคลอด
  const vhvPpRefresh = document.getElementById('vhv-pp-refresh-btn');
  const vhvPpForm = document.getElementById('vhv-pp-form');
  const vhvPpDate = document.getElementById('vhv-pp-date');
  if (vhvPpDate && !vhvPpDate.value) vhvPpDate.value = toISODate(new Date());
  if (vhvPpRefresh) vhvPpRefresh.addEventListener('click', loadVhvPostpartumList);
  if (vhvPpForm) vhvPpForm.addEventListener('submit', handleVhvPpSubmit);
}

function calcPostpartumWindows(deliveryDateStr) {
  const base = parseFlexibleDate(deliveryDateStr);
  if (!base) return null;
  const addD = (n) => {
    const d = new Date(base.getTime());
    d.setDate(d.getDate() + n);
    return toISODate(d);
  };
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const daysSince = Math.floor((today.getTime() - base.getTime()) / (1000 * 60 * 60 * 24));
  return {
    daysSince,
    v1: { from: addD(1), to: addD(7), label: 'ครั้งที่ 1 (1–7 วัน)' },
    v2: { from: addD(8), to: addD(15), label: 'ครั้งที่ 2 (8–15 วัน)' },
    v3: { from: addD(16), to: addD(42), label: 'ครั้งที่ 3 (16–42 วัน)' }
  };
}

function isPostpartumCaseDueNow(c) {
  if (c.visit1Date && c.visit2Date && c.visit3Date) return false;
  const w = calcPostpartumWindows(c.deliveryDate);
  if (!w) return false;
  if (!c.visit1Date && w.daysSince >= 0 && w.daysSince <= 10) return true;
  if (c.visit1Date && !c.visit2Date && w.daysSince >= 7 && w.daysSince <= 20) return true;
  if (!c.visit3Date && w.daysSince >= 15 && w.daysSince <= 45) return true;
  return false;
}

function getDemoPostpartumCases() {
  const d1 = new Date();
  d1.setDate(d1.getDate() - 4);
  const d2 = new Date();
  d2.setDate(d2.getDate() - 12);
  return [
    {
      rowIndex: 2, ppId: 'PP-DEMO-01', hn: '6900412', motherName: 'นางสาวสุดา ใจดี (ตัวอย่าง)', age: '27',
      phone: '081-234-5678', village: 'ม.3 บ้านหัน (รพ.สต.บ้านหัน)', motherLineId: 'DEMO-LINE-1',
      deliveryDate: toISODate(d1), deliveryType: 'ผ่าตัดคลอด (C/S)', deliveryPlace: 'รพ.โนนศิลา',
      babyGender: 'ชาย', birthWeight: '3150', feedingType: 'นมแม่ล้วน', babyNote: 'ดูดนมดี',
      visit1Date: toISODate(new Date()), visit1By: 'พยาบาล ANC', visit1Note: 'แผลแห้งดี นมคัดเล็กน้อย',
      visit2Date: '', visit2By: '', visit2Note: '',
      visit3Date: '', visit3By: '', visit3Note: '',
      postpartumRisks: 'เต้านมคัดตึง/หัวนมแตก', isHighRisk: true, contraceptionPlan: '', overallStatus: 'กำลังติดตาม'
    },
    {
      rowIndex: 3, ppId: 'PP-DEMO-02', hn: '6900123', motherName: 'นางมาลี สุขใจ (ตัวอย่าง)', age: '25',
      phone: '089-876-5432', village: 'ม.5 บ้านโนนศิลา', motherLineId: '',
      deliveryDate: toISODate(d2), deliveryType: 'คลอดปกติ (NL)', deliveryPlace: 'รพ.โนนศิลา',
      babyGender: 'หญิง', birthWeight: '2980', feedingType: 'นมแม่ล้วน', babyNote: 'แข็งแรงดี',
      visit1Date: toISODate(d2), visit1By: 'อสม. สมศรี', visit1Note: 'ปกติ',
      visit2Date: '', visit2By: '', visit2Note: '',
      visit3Date: '', visit3By: '', visit3Note: '',
      postpartumRisks: 'ปกติ', isHighRisk: false, contraceptionPlan: 'ยาฝังคุมกำเนิด', overallStatus: 'กำลังติดตาม'
    }
  ];
}

// ----------------------------------------------------------------------------
// 12.1 ฝั่งพยาบาล / เจ้าหน้าที่ รพ.สต. (แท็บ 4 เยี่ยมหลังคลอด)
// ----------------------------------------------------------------------------
async function loadPostpartumCases() {
  try {
    let res;
    if (STATE.isDemoMode) {
      res = { status: 'ok', cases: getDemoPostpartumCases() };
    } else {
      res = await callBackend({
        action: 'getPostpartumList',
        role: 'nurse',
        nurseUserId: STATE.userId,
        nursePin: STATE.nursePin || ''
      });
    }
    if (!res || res.status !== 'ok') {
      const box = document.getElementById('pp-cases-container');
      if (box && res && res.message) {
        box.innerHTML = `<div class="bg-white rounded-2xl p-5 text-center text-sm text-rose-600 border border-rose-200">⚠️ ${escapeHtml(res.message)}</div>`;
      }
      return;
    }
    STATE.ppLoaded = true;
    STATE.ppCases = res.cases || [];
    if (res.staffScope) applyStaffScopeUI(res.staffScope);
    renderPostpartumKPIs();
    renderPostpartumList();
    // อัปเดตป้าย "👶 คลอดแล้ว" ในตารางทะเบียน ANC 8 ครั้งให้ซิงค์กัน
    if (STATE.regFiltered && STATE.regFiltered.length > 0) renderRegTable();
  } catch (err) {
    console.error('loadPostpartumCases error:', err);
  }
}

function renderPostpartumKPIs() {
  const list = STATE.ppCases || [];
  const total = list.length;
  const due = list.filter(isPostpartumCaseDueNow).length;
  const risk = list.filter(c => c.isHighRisk).length;
  const done = list.filter(c => c.visit1Date && c.visit2Date && c.visit3Date).length;

  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setTxt('pp-kpi-total', total);
  setTxt('pp-kpi-due', due);
  setTxt('pp-kpi-risk', risk);
  setTxt('pp-kpi-done', done);
}

function renderPostpartumList() {
  const box = document.getElementById('pp-cases-container');
  if (!box) return;

  const q = ((document.getElementById('pp-search-input') || {}).value || '').trim().toLowerCase();
  const selPcu = ((document.getElementById('pp-pcu-filter') || {}).value || '').trim();
  const filtered = (STATE.ppCases || []).filter(c => {
    if (selPcu && !matchVillageToPcu(c.village, selPcu)) return false;
    if (q) {
      const hay = `${c.motherName || ''} ${c.hn || ''} ${c.village || ''} ${c.postpartumRisks || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (STATE.ppFilter === 'DUE' && !isPostpartumCaseDueNow(c)) return false;
    if (STATE.ppFilter === 'RISK' && !c.isHighRisk) return false;
    if (STATE.ppFilter === 'DONE' && !(c.visit1Date && c.visit2Date && c.visit3Date)) return false;
    return true;
  });

  if (filtered.length === 0) {
    box.innerHTML = `<div class="bg-white rounded-2xl p-8 text-center text-sm text-slate-400 border border-slate-100">ไม่พบรายการแม่หลังคลอดตามเงื่อนไขที่เลือก (สามารถกดปุ่ม "+ บันทึกคลอด / เพิ่มเคส" หรือกดปุ่ม "👶 คลอด" จากแท็บทะเบียน ANC 8 ครั้งได้เลย)</div>`;
    return;
  }

  box.innerHTML = filtered.map(c => {
    const w = calcPostpartumWindows(c.deliveryDate);
    const daysText = w && w.daysSince >= 0 ? `หลังคลอดวันที่ ${w.daysSince}` : '';
    const riskBadge = c.isHighRisk
      ? `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-700">🔴 เสี่ยง: ${escapeHtml(c.postpartumRisks || 'เฝ้าระวัง')}</span>`
      : `<span class="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-700">🟢 ปกติ</span>`;

    const pill = (num, doneDate, rangeObj) => {
      if (doneDate) {
        return `<div class="p-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-center">
          <strong class="block text-xs">✅ ครั้งที่ ${num}</strong>
          <span class="text-[11px]">${formatThaiDate(doneDate)}</span>
        </div>`;
      }
      const rangeText = rangeObj ? `${formatThaiDate(rangeObj.from)} – ${formatThaiDate(rangeObj.to)}` : '-';
      return `<div class="p-2 rounded-xl bg-amber-50/70 border border-amber-200 text-amber-900 text-center">
        <strong class="block text-xs">⏳ ครั้งที่ ${num}</strong>
        <span class="text-[11px]">${rangeText}</span>
      </div>`;
    };

    const nextRound = !c.visit1Date ? 1 : (!c.visit2Date ? 2 : (!c.visit3Date ? 3 : 0));

    // แถบเชื่อมโยงประวัติการฝากครรภ์ (ANC 8 ครั้ง)
    const ancInfo = c.ancSummary || findLinkedAncForPostpartum(c);
    const ancLinkBar = ancInfo
      ? `<div class="bg-medical-50/70 border border-medical-100 rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span class="text-medical-800">
            🏥 <strong>เชื่อมโยง ANC:</strong> ${escapeHtml(ancInfo.gtpal || '')} • ฝากครรภ์ <strong>${ancInfo.stagesDone || 0}/8 ครั้ง</strong> • ความเสี่ยง ANC: <strong>${escapeHtml(ancInfo.ancRisk || 'ปกติ')}</strong>
          </span>
          ${ancInfo.rowIndex ? `<button type="button" onclick="openRegEditModal(${ancInfo.rowIndex})" class="px-2.5 py-1 rounded-lg bg-white hover:bg-medical-100 text-medical-700 border border-medical-200 font-bold shrink-0">📋 ดูประวัติ ANC</button>` : ''}
        </div>`
      : '';

    return `
      <div class="bg-white rounded-2xl p-4 border ${c.isHighRisk ? 'border-rose-300 bg-rose-50/20' : 'border-slate-200'} shadow-xs space-y-3">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div class="flex items-center gap-2 flex-wrap">
              <strong class="font-display text-base text-slate-900">${escapeHtml(c.motherName)}</strong>
              <span class="text-xs text-slate-500">(HN: ${escapeHtml(c.hn || '-')})</span>
              ${daysText ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-medical-100 text-medical-700">${daysText}</span>` : ''}
            </div>
            <p class="text-xs text-slate-600 mt-0.5">
              คลอด: <strong>${c.deliveryDate ? formatThaiDate(c.deliveryDate) : '-'}</strong> (${escapeHtml(c.deliveryType || '-')})
              • ทารก: ${escapeHtml(c.babyGender || '-')} ${c.birthWeight ? escapeHtml(c.birthWeight) + ' ก.' : ''} (${escapeHtml(c.feedingType || '-')})
            </p>
            <p class="text-xs text-slate-500">หมู่บ้าน/รพ.สต.: ${escapeHtml(c.village || '-')} • โทร: ${escapeHtml(c.phone || '-')}</p>
          </div>
          ${riskBadge}
        </div>

        ${ancLinkBar}

        <div class="grid grid-cols-3 gap-2">
          ${pill(1, c.visit1Date, w ? w.v1 : null)}
          ${pill(2, c.visit2Date, w ? w.v2 : null)}
          ${pill(3, c.visit3Date, w ? w.v3 : null)}
        </div>

        <div class="flex flex-wrap gap-2 pt-1">
          <button type="button" onclick="openPostpartumEditModal(${c.rowIndex})"
            class="flex-1 min-h-[42px] px-3 rounded-xl bg-medical-600 hover:bg-medical-700 text-white font-display font-bold text-xs sm:text-sm transition">
            📝 ${nextRound > 0 ? `บันทึกเยี่ยมครั้งที่ ${nextRound}` : 'ดู / แก้ไขข้อมูล'}
          </button>
          <button type="button" onclick="sendPostpartumLine(${c.rowIndex})"
            class="min-h-[42px] px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs sm:text-sm transition">
            💬 ส่ง LINE แม่
          </button>
        </div>
      </div>
    `;
  }).join('');
}

function renderPpWindowsPreview() {
  const val = (document.getElementById('pp-delivery-date') || {}).value;
  const box = document.getElementById('pp-windows-preview');
  if (!box) return;
  const w = calcPostpartumWindows(val);
  if (!w) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = [w.v1, w.v2, w.v3].map(item => `
    <div class="bg-white rounded-xl p-2 border border-medical-200 text-center">
      <p class="font-bold text-medical-800">${item.label}</p>
      <p class="text-emerald-700 font-semibold">${formatThaiDate(item.from)} – ${formatThaiDate(item.to)}</p>
    </div>
  `).join('');
}

function resetPostpartumForm() {
  const form = document.getElementById('pp-edit-form');
  if (form) form.reset();
  document.getElementById('pp-row-index').value = '';
  document.getElementById('pp-mother-line-id').value = '';
  document.getElementById('pp-delivery-place').value = 'รพ.โนนศิลา';
  document.getElementById('pp-windows-preview').classList.add('hidden');
  const ancPrev = document.getElementById('pp-anc-preview');
  if (ancPrev) {
    ancPrev.classList.add('hidden');
    ancPrev.innerHTML = '';
  }
}

async function lookupAncForPostpartumByHn(silentIfNotFound = false) {
  const hnEl = document.getElementById('pp-hn');
  const ancPrev = document.getElementById('pp-anc-preview');
  const hnVal = (hnEl ? hnEl.value : '').trim();
  if (!hnVal) {
    if (!silentIfNotFound) showToast('กรุณากรอกเลข HN ก่อนกดดึงข้อมูล', 'info');
    return;
  }

  // 1. ตรวจสอบว่า HN นี้เคยบันทึกคลอดไว้แล้วหรือไม่ (ป้องกันบันทึกซ้ำ)
  const existingPp = (STATE.ppCases || []).find(c => String(c.hn || '').trim() === hnVal);
  if (existingPp && !document.getElementById('pp-row-index').value) {
    openPostpartumEditModal(existingPp.rowIndex);
    showToast(`พบประวัติคลอดเดิมของ HN ${hnVal} (${existingPp.motherName}) — เปิดข้อมูลเดิมให้แก้ไขแล้ว`, 'info');
    return;
  }

  // 2. โหลดทะเบียน ANC หากยังไม่ได้โหลด
  if (!STATE.regPatients || STATE.regPatients.length === 0) {
    showLoading(true);
    try { await loadRegPatients(); } finally { showLoading(false); }
  }

  const found = (STATE.regPatients || []).find(p => String(p.hn || '').trim() === hnVal);
  if (!found) {
    if (ancPrev) ancPrev.classList.add('hidden');
    if (!silentIfNotFound) {
      showToast(`ไม่พบเลข HN ${hnVal} ในทะเบียน ANC 8 ครั้ง (สามารถกรอกข้อมูลมารดาเองได้)`, 'info');
    }
    return;
  }

  // 3. เติมข้อมูลมารดาและประวัติเสี่ยงจากทะเบียน ANC 8 ครั้งอัตโนมัติ
  document.getElementById('pp-name').value = found.name || '';
  if (found.age) document.getElementById('pp-age').value = found.age;
  if (found.note) document.getElementById('pp-village').value = found.note;
  if (isRegHighRisk(found.risk)) {
    document.getElementById('pp-chk-risk').checked = true;
    const riskEl = document.getElementById('pp-risk-text');
    if (riskEl && !riskEl.value.includes(found.risk)) {
      riskEl.value = riskEl.value ? `${riskEl.value}, ${found.risk}` : found.risk;
    }
  }

  let stagesDone = 0;
  for (let k = 1; k <= 8; k++) {
    if (found[`anc${k}Date`]) stagesDone++;
  }
  if (ancPrev) {
    ancPrev.innerHTML = `✅ <strong>ดึงข้อมูลจากทะเบียน ANC 8 ครั้งสำเร็จ:</strong> G${found.gravida || '-'} T${found.term || '-'} P${found.preterm || '-'} A${found.abortion || '-'} L${found.living || '-'} • ฝากครรภ์ <strong>${stagesDone}/8 ครั้ง</strong> • ความเสี่ยง ANC: <strong>${escapeHtml(found.risk || 'ปกติ')}</strong>${found.edd37wk ? ' • ครบ 37 wk: ' + formatThaiDate(regDateToIso(found.edd37wk)) : ''}`;
    ancPrev.classList.remove('hidden');
  }
  showToast(`ดึงข้อมูล "${found.name}" (HN: ${hnVal}) จากทะเบียน ANC เรียบร้อยแล้ว`, 'success');
}

function openPostpartumModal() {
  resetPostpartumForm();
  document.getElementById('pp-modal-title').textContent = '👶 บันทึกคลอด & เริ่มติดตามเยี่ยมหลังคลอด 3 ครั้ง';
  document.getElementById('pp-delivery-date').value = toISODate(new Date());
  renderPpWindowsPreview();
  document.getElementById('pp-edit-modal').classList.remove('hidden');
}

function openPostpartumEditModal(rowIndex) {
  const c = (STATE.ppCases || []).find(item => Number(item.rowIndex) === Number(rowIndex));
  if (!c) return;
  resetPostpartumForm();
  document.getElementById('pp-modal-title').textContent = `✏️ อัปเดตเยี่ยมหลังคลอด: ${c.motherName}`;
  document.getElementById('pp-row-index').value = c.rowIndex;
  document.getElementById('pp-mother-line-id').value = c.motherLineId || '';
  document.getElementById('pp-hn').value = c.hn || '';
  document.getElementById('pp-name').value = c.motherName || '';
  document.getElementById('pp-age').value = c.age || '';
  document.getElementById('pp-phone').value = c.phone || '';
  document.getElementById('pp-village').value = c.village || '';
  document.getElementById('pp-delivery-date').value = regDateToIso(c.deliveryDate);
  document.getElementById('pp-delivery-type').value = c.deliveryType || 'คลอดปกติ (NL)';
  document.getElementById('pp-delivery-place').value = c.deliveryPlace || 'รพ.โนนศิลา';
  document.getElementById('pp-baby-gender').value = c.babyGender || '';
  document.getElementById('pp-birth-weight').value = c.birthWeight || '';
  document.getElementById('pp-feeding').value = c.feedingType || 'นมแม่ล้วน';
  document.getElementById('pp-baby-note').value = c.babyNote || '';
  document.getElementById('pp-chk-risk').checked = Boolean(c.isHighRisk);
  document.getElementById('pp-risk-text').value = c.isHighRisk ? (c.postpartumRisks || '') : '';
  document.getElementById('pp-v1-date').value = regDateToIso(c.visit1Date);
  document.getElementById('pp-v1-by').value = c.visit1By || '';
  document.getElementById('pp-v1-note').value = c.visit1Note || '';
  document.getElementById('pp-v2-date').value = regDateToIso(c.visit2Date);
  document.getElementById('pp-v2-by').value = c.visit2By || '';
  document.getElementById('pp-v2-note').value = c.visit2Note || '';
  document.getElementById('pp-v3-date').value = regDateToIso(c.visit3Date);
  document.getElementById('pp-v3-by').value = c.visit3By || '';
  document.getElementById('pp-v3-note').value = c.visit3Note || '';
  document.getElementById('pp-contraception').value = c.contraceptionPlan || '';

  // เติมชื่อผู้เยี่ยมอัตโนมัติในรอบถัดไปที่ยังว่าง
  const staffLabel = STATE.displayName !== 'ผู้ใช้งานทั่วไป' ? STATE.displayName : 'เจ้าหน้าที่คลินิก ANC / รพ.สต.';
  if (!c.visit1Date && !document.getElementById('pp-v1-by').value) document.getElementById('pp-v1-by').value = staffLabel;
  else if (c.visit1Date && !c.visit2Date && !document.getElementById('pp-v2-by').value) document.getElementById('pp-v2-by').value = staffLabel;
  else if (c.visit2Date && !c.visit3Date && !document.getElementById('pp-v3-by').value) document.getElementById('pp-v3-by').value = staffLabel;

  renderPpWindowsPreview();
  document.getElementById('pp-edit-modal').classList.remove('hidden');
}

function transferAncToPostpartum(rowIndex) {
  const p = (STATE.regPatients || []).find(item => Number(item.rowIndex) === Number(rowIndex));
  if (!p) return;
  openPostpartumModal();
  document.getElementById('pp-hn').value = p.hn || '';
  document.getElementById('pp-name').value = p.name || '';
  document.getElementById('pp-age').value = p.age || '';
  document.getElementById('pp-village').value = p.note || '';
  if (isRegHighRisk(p.risk)) {
    document.getElementById('pp-chk-risk').checked = true;
    document.getElementById('pp-risk-text').value = p.risk;
  }
  showToast(`ดึงข้อมูล "${p.name}" จากทะเบียน ANC 8 ครั้งแล้ว กรุณาระบุวันคลอดและข้อมูลทารก`, 'info');
}

function closePostpartumModal() {
  document.getElementById('pp-edit-modal').classList.add('hidden');
}

function appendPpRiskTag(tag) {
  document.getElementById('pp-chk-risk').checked = true;
  const inp = document.getElementById('pp-risk-text');
  const cur = inp.value.split(',').map(s => s.trim()).filter(Boolean);
  if (!cur.includes(tag)) cur.push(tag);
  inp.value = cur.join(', ');
}

async function handlePostpartumSubmit(e) {
  e.preventDefault();
  const formData = {
    rowIndex: document.getElementById('pp-row-index').value || null,
    motherLineId: document.getElementById('pp-mother-line-id').value || '',
    hn: document.getElementById('pp-hn').value.trim(),
    motherName: document.getElementById('pp-name').value.trim(),
    age: document.getElementById('pp-age').value.trim(),
    phone: document.getElementById('pp-phone').value.trim(),
    village: document.getElementById('pp-village').value.trim(),
    deliveryDate: document.getElementById('pp-delivery-date').value.trim(),
    deliveryType: document.getElementById('pp-delivery-type').value,
    deliveryPlace: document.getElementById('pp-delivery-place').value.trim(),
    babyGender: document.getElementById('pp-baby-gender').value,
    birthWeight: document.getElementById('pp-birth-weight').value.trim(),
    feedingType: document.getElementById('pp-feeding').value,
    babyNote: document.getElementById('pp-baby-note').value.trim(),
    isHighRisk: document.getElementById('pp-chk-risk').checked,
    postpartumRisks: document.getElementById('pp-risk-text').value.trim(),
    visit1Date: document.getElementById('pp-v1-date').value.trim(),
    visit1By: document.getElementById('pp-v1-by').value.trim(),
    visit1Note: document.getElementById('pp-v1-note').value.trim(),
    visit2Date: document.getElementById('pp-v2-date').value.trim(),
    visit2By: document.getElementById('pp-v2-by').value.trim(),
    visit2Note: document.getElementById('pp-v2-note').value.trim(),
    visit3Date: document.getElementById('pp-v3-date').value.trim(),
    visit3By: document.getElementById('pp-v3-by').value.trim(),
    visit3Note: document.getElementById('pp-v3-note').value.trim(),
    contraceptionPlan: document.getElementById('pp-contraception').value.trim()
  };

  showLoading(true);
  try {
    let res;
    if (STATE.isDemoMode) {
      res = { status: 'ok', message: 'บันทึกข้อมูลเยี่ยมหลังคลอดเรียบร้อยแล้ว (Demo Mode)' };
    } else {
      res = await callBackend({
        action: 'savePostpartumCase',
        nurseUserId: STATE.userId,
        nursePin: STATE.nursePin || '',
        formData
      });
    }
    if (res.status === 'ok') {
      closePostpartumModal();
      showToast(`✅ ${res.message}`, 'success');
      await loadPostpartumCases();
      switchNurseTab('postpartum');
    } else {
      showToast(res.message || 'บันทึกข้อมูลไม่สำเร็จ', 'error');
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    showLoading(false);
  }
}

async function sendPostpartumLine(rowIndex) {
  showLoading(true);
  try {
    let res;
    if (STATE.isDemoMode) {
      res = { status: 'ok', message: 'จำลองส่ง LINE แจ้งเตือนคุณแม่เรียบร้อยแล้ว' };
    } else {
      res = await callBackend({
        action: 'sendPostpartumLineReminder',
        nurseUserId: STATE.userId,
        nursePin: STATE.nursePin || '',
        rowIndex
      });
    }
    showToast(res.message || (res.status === 'ok' ? 'ส่ง LINE สำเร็จ' : 'ส่ง LINE ไม่สำเร็จ'), res.status === 'ok' ? 'success' : 'error');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    showLoading(false);
  }
}

function exportPostpartumCSV() {
  if (!STATE.ppCases.length) {
    showToast('ยังไม่มีข้อมูลเยี่ยมหลังคลอดให้ส่งออก', 'info');
    return;
  }
  const headers = [
    'รหัส', 'HN', 'ชื่อ-สกุล มารดา', 'อายุ', 'เบอร์โทร', 'หมู่บ้าน/รพ.สต.',
    'วันคลอด', 'วิธีคลอด', 'สถานที่คลอด', 'เพศทารก', 'น้ำหนักแรกเกิด(ก.)', 'การให้นม', 'หมายเหตุทารก',
    'เยี่ยม1_วันที่', 'เยี่ยม1_ผู้เยี่ยม', 'เยี่ยม1_ผล',
    'เยี่ยม2_วันที่', 'เยี่ยม2_ผู้เยี่ยม', 'เยี่ยม2_ผล',
    'เยี่ยม3_วันที่', 'เยี่ยม3_ผู้เยี่ยม', 'เยี่ยม3_ผล',
    'ภาวะเสี่ยงหลังคลอด', 'คุมกำเนิด', 'สถานะรวม'
  ];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = STATE.ppCases.map(c => [
    c.ppId, c.hn, c.motherName, c.age, c.phone, c.village,
    c.deliveryDate, c.deliveryType, c.deliveryPlace, c.babyGender, c.birthWeight, c.feedingType, c.babyNote,
    c.visit1Date, c.visit1By, c.visit1Note,
    c.visit2Date, c.visit2By, c.visit2Note,
    c.visit3Date, c.visit3By, c.visit3Note,
    c.postpartumRisks, c.contraceptionPlan, c.overallStatus
  ].map(esc).join(','));

  const csv = '\uFEFF' + [headers.map(esc).join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Postpartum_Care_NonSila_${toISODate(new Date())}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('ส่งออกรายงานเยี่ยมหลังคลอด CSV เรียบร้อยแล้ว', 'success');
}

// ----------------------------------------------------------------------------
// 12.2 ฝั่ง อสม. บันทึกเยี่ยมบ้านหลังคลอด
// ----------------------------------------------------------------------------
async function loadVhvPostpartumList() {
  const sel = document.getElementById('vhv-pp-case-select');
  if (!sel) return;
  try {
    let res;
    if (STATE.isDemoMode) {
      res = { status: 'ok', cases: getDemoPostpartumCases() };
    } else {
      res = await callBackend({ action: 'getPostpartumList', role: 'vhv', vhvUserId: STATE.userId });
    }
    if (!res || res.status !== 'ok') return;
    STATE.vhvPpCases = (res.cases || []).filter(c => !(c.visit1Date && c.visit2Date && c.visit3Date));
    if (STATE.vhvPpCases.length === 0) {
      sel.innerHTML = `<option value="">-- ยังไม่มีคุณแม่หลังคลอดที่รอเยี่ยม --</option>`;
      return;
    }
    sel.innerHTML = `<option value="">-- เลือกคุณแม่หลังคลอด (${STATE.vhvPpCases.length} ราย) --</option>`
      + STATE.vhvPpCases.map(c => {
        const nextRound = !c.visit1Date ? 1 : (!c.visit2Date ? 2 : 3);
        return `<option value="${c.rowIndex}" data-next-round="${nextRound}">${escapeHtml(c.motherName)} (${escapeHtml(c.village || 'ไม่ระบุหมู่บ้าน')}) — รอเยี่ยมครั้งที่ ${nextRound}</option>`;
      }).join('');

    sel.onchange = () => {
      const opt = sel.options[sel.selectedIndex];
      const nr = opt ? opt.getAttribute('data-next-round') : '';
      if (nr) document.getElementById('vhv-pp-round').value = nr;
    };
  } catch (err) {
    console.error('loadVhvPostpartumList error:', err);
  }
}

async function handleVhvPpSubmit(e) {
  e.preventDefault();
  const rowIndex = document.getElementById('vhv-pp-case-select').value;
  if (!rowIndex) {
    showToast('กรุณาเลือกคุณแม่หลังคลอดที่ต้องการบันทึก', 'error');
    return;
  }
  const warningSigns = Array.from(document.querySelectorAll('input[name="vhv-pp-warn"]:checked')).map(el => el.value);
  const payload = {
    action: 'vhvSubmitPostpartumVisit',
    rowIndex: parseInt(rowIndex, 10),
    visitRound: parseInt(document.getElementById('vhv-pp-round').value, 10),
    visitDate: document.getElementById('vhv-pp-date').value,
    vhvUserId: STATE.userId,
    vhvName: document.getElementById('vhv-pp-name').value.trim() || STATE.displayName,
    warningSigns,
    note: document.getElementById('vhv-pp-note').value.trim()
  };

  showLoading(true);
  try {
    let res;
    if (STATE.isDemoMode) {
      res = { status: 'ok', message: warningSigns.length > 0 ? 'บันทึกผลและแจ้งเตือนพยาบาลทันที (Demo)' : 'บันทึกเยี่ยมบ้านหลังคลอดสำเร็จ (Demo)' };
    } else {
      res = await callBackend(payload);
    }
    if (res.status === 'ok') {
      showToast(`✅ ${res.message}`, 'success');
      e.target.reset();
      document.getElementById('vhv-pp-date').value = toISODate(new Date());
      await loadVhvPostpartumList();
    } else {
      showToast(res.message || 'บันทึกไม่สำเร็จ', 'error');
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    showLoading(false);
  }
}

// ----------------------------------------------------------------------------
// 12.3 ฝั่งคุณแม่หลังคลอด (แสดงสมุดดูแลหลังคลอดดิจิทัลอัตโนมัติใน LINE)
// ----------------------------------------------------------------------------
async function loadMyPostpartumSummary() {
  const card = document.getElementById('preg-postpartum-card');
  if (!card) return;
  try {
    let res;
    if (STATE.isDemoMode) {
      res = { status: 'ok', found: true, record: getDemoPostpartumCases()[0] };
    } else {
      res = await callBackend({ action: 'getMyPostpartumSummary', userId: STATE.userId });
    }
    if (!res || res.status !== 'ok' || !res.found || !res.record) {
      card.classList.add('hidden');
      return;
    }

    const r = res.record;
    const w = calcPostpartumWindows(r.deliveryDate);
    document.getElementById('preg-pp-title').textContent = `ยินดีด้วยค่ะคุณแม่ ${r.motherName} 👶💚`;
    document.getElementById('preg-pp-sub').textContent = `หลังคลอดวันที่ ${w ? Math.max(0, w.daysSince) : '-'} • น้อง${r.babyGender || ''} ${r.birthWeight ? '(' + r.birthWeight + ' กรัม)' : ''} • ${r.feedingType || ''}`;

    const visitRow = (num, doneDate, rangeObj, desc) => {
      if (doneDate) {
        return `<div class="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-2">
          <div><strong class="text-emerald-800">✅ ครั้งที่ ${num} (${desc})</strong><p class="text-xs text-slate-600">เยี่ยมเรียบร้อยเมื่อ ${formatThaiDate(doneDate)}</p></div>
          <span class="px-2.5 py-0.5 rounded-full bg-emerald-600 text-white text-xs font-bold shrink-0">เสร็จแล้ว</span>
        </div>`;
      }
      const rangeStr = rangeObj ? `${formatThaiDate(rangeObj.from)} – ${formatThaiDate(rangeObj.to)}` : '-';
      return `<div class="p-3 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between gap-2">
        <div><strong class="text-amber-900">⏳ ครั้งที่ ${num} (${desc})</strong><p class="text-xs text-slate-600">ช่วงเยี่ยม: ${rangeStr}</p></div>
        <span class="px-2.5 py-0.5 rounded-full bg-amber-500 text-white text-xs font-bold shrink-0">รอเยี่ยม</span>
      </div>`;
    };

    document.getElementById('preg-pp-visits-list').innerHTML =
      visitRow(1, r.visit1Date, w ? w.v1 : null, '1–7 วันหลังคลอด') +
      visitRow(2, r.visit2Date, w ? w.v2 : null, '8–15 วันหลังคลอด') +
      visitRow(3, r.visit3Date, w ? w.v3 : null, '16–42 วันหลังคลอด');

    card.classList.remove('hidden');
  } catch (err) {
    console.warn('loadMyPostpartumSummary warning:', err);
  }
}


// ----------------------------------------------------------------------------
// 12.4 แสดงสิทธิ์หน่วยงาน รพ.สต. (PDPA Scope) & ตัวช่วยเชื่อมโยง ANC ↔ เยี่ยมหลังคลอด 2 ทาง
// ----------------------------------------------------------------------------
function applyStaffScopeUI(scope) {
  if (!scope) return;
  STATE.staffScope = scope;

  const banner = document.getElementById('nurse-scope-banner');
  if (banner) {
    banner.classList.remove('hidden');
    if (scope.isAdmin) {
      banner.className = 'rounded-2xl px-4 py-2.5 text-xs sm:text-sm font-semibold flex items-center justify-between gap-2 flex-wrap border bg-emerald-50 border-emerald-200 text-emerald-900';
      banner.innerHTML = `<span>🏥 สิทธิ์แม่ข่าย: <strong>${escapeHtml(scope.department || 'คลินิกฝากครรภ์ รพ.โนนศิลา')}</strong></span><span class="text-xs px-2.5 py-0.5 rounded-full bg-emerald-600 text-white font-bold">เห็นข้อมูลทั้งอำเภอ (6 รพ.สต.)</span>`;
    } else {
      banner.className = 'rounded-2xl px-4 py-2.5 text-xs sm:text-sm font-semibold flex items-center justify-between gap-2 flex-wrap border bg-sky-50 border-sky-200 text-sky-900';
      banner.innerHTML = `<span>🔐 สิทธิ์เฉพาะเขต: <strong>${escapeHtml(scope.pcuName)} (${escapeHtml(scope.pcuCode || '')})</strong></span><span class="text-xs px-2.5 py-0.5 rounded-full bg-sky-600 text-white font-bold">คุ้มครองข้อมูลตาม PDPA</span>`;
    }
  }

  // ล็อกตัวกรอง รพ.สต. ในแท็บ 4 เป็นหน่วยงานตัวเองหากไม่ใช่แม่ข่าย
  const pcuFilter = document.getElementById('pp-pcu-filter');
  if (pcuFilter && !scope.isAdmin && scope.pcuName) {
    pcuFilter.value = scope.pcuName;
    pcuFilter.disabled = true;
    pcuFilter.classList.add('opacity-75', 'cursor-not-allowed');
  }
}

function findLinkedPostpartumForAnc(p) {
  if (!p || !Array.isArray(STATE.ppCases) || STATE.ppCases.length === 0) return null;
  const pHn = String(p.hn || '').trim();
  const pName = String(p.name || '').replace(/\s+/g, ' ').trim();
  return STATE.ppCases.find(c => {
    const cHn = String(c.hn || '').trim();
    const cName = String(c.motherName || '').replace(/\s+/g, ' ').trim();
    if (pHn && cHn && pHn === cHn) return true;
    if (pName && cName && pName === cName) return true;
    return false;
  }) || null;
}

function findLinkedAncForPostpartum(c) {
  if (!c || !Array.isArray(STATE.regPatients) || STATE.regPatients.length === 0) return null;
  const cHn = String(c.hn || '').trim();
  const cName = String(c.motherName || '').replace(/\s+/g, ' ').trim();
  const p = STATE.regPatients.find(item => {
    const pHn = String(item.hn || '').trim();
    const pName = String(item.name || '').replace(/\s+/g, ' ').trim();
    if (cHn && pHn && cHn === pHn) return true;
    if (cName && pName && cName === pName) return true;
    return false;
  });
  if (!p) return null;
  let stagesDone = 0;
  for (let k = 1; k <= 8; k++) {
    if (p[`anc${k}Date`]) stagesDone++;
  }
  return {
    rowIndex: p.rowIndex,
    gtpal: `G${p.gravida || '-'} T${p.term || '-'} P${p.preterm || '-'} A${p.abortion || '-'} L${p.living || '-'}`,
    stagesDone,
    ancRisk: p.risk || 'ปกติ'
  };
}


/**
 * ซิงค์คำนวณ 3 ช่องอัตโนมัติในฟอร์มกรอกฝากครรภ์: LMP ↔ กำหนดคลอด (EDC 40 wk) ↔ ครบ 37 wk + แสดง GA ปัจจุบัน
 */
function syncRegPregnancyDates(source) {
  const lmpEl = document.getElementById('reg-lmp');
  const edcEl = document.getElementById('reg-edc');
  const edd37El = document.getElementById('reg-edd37');
  const gaBox = document.getElementById('reg-ga-summary');
  const gaTxt = document.getElementById('reg-ga-current-text');
  const d12Txt = document.getElementById('reg-ga-12w-text');
  if (!lmpEl || !edcEl || !edd37El) return;

  let lmpDate = null;
  if (source === 'lmp' && lmpEl.value) {
    lmpDate = parseFlexibleDate(lmpEl.value);
  } else if (source === 'edc' && edcEl.value) {
    const edc = parseFlexibleDate(edcEl.value);
    if (edc) {
      lmpDate = new Date(edc.getTime());
      lmpDate.setDate(lmpDate.getDate() - 280);
    }
  } else if (source === 'edd37' && edd37El.value) {
    const g37 = parseFlexibleDate(edd37El.value);
    if (g37) {
      lmpDate = new Date(g37.getTime());
      lmpDate.setDate(lmpDate.getDate() - 259);
    }
  }

  if (!lmpDate) {
    if (gaBox) gaBox.classList.add('hidden');
    return;
  }

  const ga = calculateGestationalAge(toISODate(lmpDate));
  if (source !== 'lmp') lmpEl.value = toISODate(lmpDate);
  if (source !== 'edc') edcEl.value = ga.edc || '';
  if (source !== 'edd37') edd37El.value = ga.ga37 || '';

  if (gaBox && gaTxt && d12Txt) {
    gaTxt.textContent = ga.hasLmp ? ga.gaDisplay : '-';
    d12Txt.textContent = ga.deadline12W ? formatThaiDate(ga.deadline12W) : '-';
    gaBox.classList.remove('hidden');
  }
}


// ============================================================================
// 13. VHV WHITELIST GATE (ยืนยันตัวตน อสม. เพื่อป้องกันข้อมูลคนไข้รั่วตาม PDPA)
// ============================================================================
async function checkVhvAccessAndRender() {
  const gateWrap = document.getElementById('vhv-gate-container');
  const authWrap = document.getElementById('vhv-authorized-content');
  const scopeBanner = document.getElementById('vhv-scope-banner');
  if (!gateWrap || !authWrap) return;

  if (STATE.isDemoMode) {
    gateWrap.classList.add('hidden');
    authWrap.classList.remove('hidden');
    if (scopeBanner) {
      scopeBanner.classList.remove('hidden');
      scopeBanner.innerHTML = `<span>👩‍⚕️ สิทธิ์ อสม. (โหมดทดลอง)</span><span class="text-xs px-2.5 py-0.5 rounded-full bg-emerald-600 text-white font-bold">Demo Sandbox</span>`;
    }
    return true;
  }

  showLoading(true);
  try {
    const res = await callBackend({ action: 'checkVhvAccess', vhvUserId: STATE.userId });
    if (res.status !== 'ok') {
      authWrap.classList.add('hidden');
      gateWrap.classList.remove('hidden');
      renderVhvAccessGate(res.accessStatus || 'NOT_REGISTERED', res.message);
      return false;
    }

    gateWrap.classList.add('hidden');
    gateWrap.innerHTML = '';
    authWrap.classList.remove('hidden');
    const sc = res.vhvScope || {};
    if (scopeBanner) {
      scopeBanner.classList.remove('hidden');
      scopeBanner.innerHTML = `<span>👩‍⚕️ อสม. <strong>${escapeHtml(sc.vhvName || STATE.displayName)}</strong>${sc.pcuName ? ' • เขต ' + escapeHtml(sc.pcuName) : ''}</span><span class="text-xs px-2.5 py-0.5 rounded-full bg-emerald-600 text-white font-bold">ยืนยันสิทธิ์ PDPA แล้ว</span>`;
    }
    const vhvNameEl = document.getElementById('vhv-pp-name');
    if (vhvNameEl && !vhvNameEl.value && sc.vhvName) vhvNameEl.value = sc.vhvName;
    return true;
  } catch (err) {
    showToast(err.message, 'error');
    return false;
  } finally {
    showLoading(false);
  }
}

function renderVhvAccessGate(accessStatus, message) {
  const container = document.getElementById('vhv-gate-container');
  if (!container) return;

  if (accessStatus === 'PENDING') {
    container.innerHTML = `
      <div class="bg-amber-50 border border-amber-200 rounded-2xl p-6 text-center space-y-4">
        <div class="text-4xl">⏳</div>
        <h3 class="font-display font-bold text-lg text-amber-800">อยู่ระหว่างรอการอนุมัติสิทธิ์ อสม.</h3>
        <p class="text-sm text-amber-700">${escapeHtml(message || 'คำขอของท่านถูกส่งแล้ว กรุณารอเจ้าหน้าที่ รพ.โนนศิลา กดอนุมัติในระบบ')}</p>
        <button type="button" onclick="checkVhvAccessAndRender()"
          class="min-h-[48px] px-6 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-display font-bold transition">
          🔄 ตรวจสอบสิทธิ์อีกครั้ง
        </button>
      </div>
    `;
    return;
  }

  if (accessStatus === 'NO') {
    container.innerHTML = `
      <div class="bg-red-50 border border-red-200 rounded-2xl p-6 text-center space-y-3">
        <div class="text-4xl">⛔</div>
        <h3 class="font-display font-bold text-lg text-red-800">ไม่สามารถเข้าใช้งานส่วน อสม. ได้</h3>
        <p class="text-sm text-red-700">${escapeHtml(message || 'บัญชีของท่านไม่ได้รับอนุญาต กรุณาติดต่อเจ้าหน้าที่คลินิก ANC รพ.โนนศิลา')}</p>
      </div>
    `;
    return;
  }

  container.innerHTML = `
    <div class="space-y-4">
      <div class="bg-rose-50 border border-rose-200 rounded-2xl p-5 text-center space-y-2">
        <div class="text-4xl">🔒</div>
        <h3 class="font-display font-bold text-lg text-rose-800">สงวนสิทธิ์เฉพาะ อสม. ที่ลงทะเบียนแล้วเท่านั้น</h3>
        <p class="text-sm text-rose-700">${escapeHtml(message || 'เพื่อคุ้มครองข้อมูลผู้รับบริการตามกฎหมาย PDPA กรุณาลงทะเบียนยืนยันตัวตน อสม. ก่อนเข้าใช้งาน')}</p>
      </div>

      <form id="vhv-register-form" class="bg-white border border-medical-200 rounded-2xl p-5 shadow-sm space-y-4">
        <div class="flex items-center gap-3 border-b border-slate-100 pb-3">
          <div class="w-11 h-11 rounded-xl bg-softgreen-100 text-2xl flex items-center justify-center shrink-0">👩‍⚕️</div>
          <div>
            <h3 class="font-display font-bold text-lg text-medical-800">ลงทะเบียนยืนยันตัวตน อสม.</h3>
            <p class="text-xs sm:text-sm text-slate-500">เจ้าหน้าที่ รพ.โนนศิลา จะตรวจสอบและอนุมัติสิทธิ์ให้เฉพาะ อสม. ในพื้นที่ อ.โนนศิลา</p>
          </div>
        </div>

        <div class="space-y-3">
          <div>
            <label for="reg-vhv-name" class="block text-sm font-semibold text-slate-700 mb-1">ชื่อ-สกุล อสม. <span class="text-red-500">*</span></label>
            <input id="reg-vhv-name" type="text" required value="${escapeHtml(STATE.displayName !== 'ผู้ใช้งานทั่วไป' ? STATE.displayName : '')}" placeholder="เช่น นางสมศรี ใจดี"
              class="w-full min-h-[48px] px-4 py-2 rounded-xl border border-slate-300 outline-none focus:border-medical-500" />
          </div>
          <div>
            <label for="reg-vhv-phone" class="block text-sm font-semibold text-slate-700 mb-1">เบอร์โทรติดต่อ <span class="text-red-500">*</span></label>
            <input id="reg-vhv-phone" type="tel" required placeholder="08X-XXX-XXXX"
              class="w-full min-h-[48px] px-4 py-2 rounded-xl border border-slate-300 outline-none focus:border-medical-500" />
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label for="reg-vhv-pcu" class="block text-sm font-semibold text-slate-700 mb-1">รพ.สต. ที่สังกัด <span class="text-red-500">*</span></label>
              <select id="reg-vhv-pcu" required onchange="updateVhvVillageDropdown()"
                class="w-full min-h-[48px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white outline-none focus:border-medical-500">
                <option value="">-- เลือก รพ.สต. --</option>
                <option value="รพ.สต.โนนแดง">รพ.สต.โนนแดง (04480)</option>
                <option value="รพ.สต.โนนศิลา">รพ.สต.โนนศิลา (04475)</option>
                <option value="รพ.สต.บ้านวังยาว">รพ.สต.บ้านวังยาว (04476)</option>
                <option value="รพ.สต.บ้านหัน">รพ.สต.บ้านหัน (04477)</option>
                <option value="รพ.สต.เปือยใหญ่">รพ.สต.เปือยใหญ่ (04478)</option>
                <option value="รพ.สต.หนองปลาหมอ">รพ.สต.หนองปลาหมอ (04479)</option>
              </select>
            </div>
            <div>
              <label for="reg-vhv-village" class="block text-sm font-semibold text-slate-700 mb-1">หมู่บ้านที่รับผิดชอบ <span class="text-red-500">*</span></label>
              <select id="reg-vhv-village" required
                class="w-full min-h-[48px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white outline-none focus:border-medical-500">
                <option value="">-- กรุณาเลือก รพ.สต. ก่อน --</option>
              </select>
            </div>
          </div>
        </div>

        <button type="submit"
          class="w-full min-h-[50px] rounded-xl bg-gradient-to-r from-medical-600 to-softgreen-600 text-white font-display font-bold text-base shadow-md">
          📩 ส่งคำขอยืนยันตัวตน อสม.
        </button>
      </form>
    </div>
  `;

  document.getElementById('vhv-register-form').addEventListener('submit', handleVhvAccessRequest);
}

function updateVhvVillageDropdown() {
  const pcuEl = document.getElementById('reg-vhv-pcu');
  const vilEl = document.getElementById('reg-vhv-village');
  if (!pcuEl || !vilEl) return;
  const selPcu = pcuEl.value;
  if (!selPcu) {
    vilEl.innerHTML = `<option value="">-- กรุณาเลือก รพ.สต. ก่อน --</option>`;
    return;
  }
  const list = NONSILA_PCU_VILLAGES.filter(v => v.pcu === selPcu);
  vilEl.innerHTML = `<option value="">-- เลือกหมู่บ้าน (${list.length} หมู่บ้าน) --</option>`
    + list.map(v => {
      const fullVal = `ม.${v.moo} บ้าน${v.name} ต.${v.tambon} (${v.pcu})`;
      return `<option value="${escapeHtml(fullVal)}">ม.${v.moo} บ้าน${v.name} ต.${v.tambon}</option>`;
    }).join('');
}

async function handleVhvAccessRequest(e) {
  e.preventDefault();
  const payload = {
    action: 'requestVhvAccess',
    vhvUserId: STATE.userId,
    vhvName: document.getElementById('reg-vhv-name').value.trim(),
    village: document.getElementById('reg-vhv-village').value.trim(),
    phone: document.getElementById('reg-vhv-phone').value.trim()
  };

  showLoading(true);
  try {
    const res = await callBackend(payload);
    if (res.status === 'ok') {
      showToast(res.message || 'ส่งคำขอสิทธิ์ อสม. เรียบร้อยแล้ว', 'success');
      if (res.accessStatus === 'YES') {
        await checkVhvAccessAndRender();
      } else {
        renderVhvAccessGate('PENDING', res.message);
      }
    } else {
      showToast(res.message || 'ไม่สามารถส่งคำขอได้', 'error');
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    showLoading(false);
  }
}
