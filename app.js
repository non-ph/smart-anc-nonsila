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
  nurseCasesCache: []
};

let toastTimer = null;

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

  // โหลดข้อมูลเฉพาะเมื่อผู้ใช้ยินยอม PDPA แล้วเท่านั้น
  if (!STATE.pdpaAccepted) return;

  if (role === 'nurse') {
    loadNurseCases();
  } else if (role === 'pregnant') {
    loadMyANCSummary();
  }
}

function switchVhvTab(tab) {
  const isScreen = tab === 'screen';
  document.getElementById('vhv-screen-form').classList.toggle('hidden', !isScreen);
  document.getElementById('vhv-list-panel').classList.toggle('hidden', isScreen);

  document.querySelectorAll('.vhv-tab-btn').forEach(btn => {
    const active = btn.getAttribute('data-vhv-tab') === tab;
    btn.className = active
      ? 'vhv-tab-btn min-h-[48px] rounded-xl font-display font-semibold text-base bg-medical-600 text-white shadow-sm transition'
      : 'vhv-tab-btn min-h-[48px] rounded-xl font-display font-semibold text-base text-slate-600 hover:bg-medical-50 transition';
  });

  if (!isScreen) {
    loadVhvCases();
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
    } else if (STATE.role === 'pregnant') {
      loadMyANCSummary();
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
      STATE.nurseCasesCache = [];
      updateNurseKPIs([]);
      document.getElementById('nurse-village-summary').classList.add('hidden');
      renderNurseAccessGate(res.accessStatus || 'NOT_REGISTERED', res.message);
      return false;
    }

    STATE.nurseCasesCache = res.cases || [];
    updateNurseKPIs(STATE.nurseCasesCache);
    renderVillageSummary(STATE.nurseCasesCache);
    renderNurseCases();
    return true;
  } catch (err) {
    showToast(err.message, 'error');
    return false;
  } finally {
    showLoading(false);
  }
}
function renderNurseAccessGate(accessStatus, message) {
  const container = document.getElementById('nurse-cases-container');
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
            <h3 class="font-display font-bold text-lg text-medical-800">ลงทะเบียนขอสิทธิ์เจ้าหน้าที่ (Whitelist)</h3>
            <p class="text-xs sm:text-sm text-slate-500">ส่ง LINE User ID ให้แอดมินกดอนุมัติสิทธิ์ใน Google Sheets</p>
          </div>
        </div>

        <div class="space-y-3">
          <div>
            <label for="reg-nurse-name" class="block text-sm font-semibold text-slate-700 mb-1">ชื่อ-สกุล เจ้าหน้าที่ <span class="text-red-500">*</span></label>
            <input id="reg-nurse-name" type="text" required value="${escapeHtml(STATE.displayName !== 'ผู้ใช้งานทั่วไป' ? STATE.displayName : '')}" placeholder="เช่น พว.สมใจ ใจดี"
              class="w-full min-h-[48px] px-4 py-2 rounded-xl border border-slate-300 outline-none focus:border-medical-500" />
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label for="reg-nurse-dept" class="block text-sm font-semibold text-slate-700 mb-1">หน่วยงาน / ตำแหน่ง <span class="text-red-500">*</span></label>
              <input id="reg-nurse-dept" type="text" required value="คลินิกฝากครรภ์ (ANC) รพ.โนนศิลา"
                class="w-full min-h-[48px] px-4 py-2 rounded-xl border border-slate-300 outline-none focus:border-medical-500" />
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
          <button type="button" onclick="openAncModalByIndex(${cacheIdx})"
            class="w-full min-h-[46px] rounded-xl bg-medical-600 hover:bg-medical-700 text-white font-display font-semibold transition">
            🩺 ยืนยันการรับฝากครรภ์ &amp; บันทึก GA จริง
          </button>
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
function parseFlexibleDate(val) {
  if (!val) return null;
  if (val instanceof Date && !isNaN(val.getTime())) {
    const d = new Date(val.getTime());
    if (d.getFullYear() > 2400) d.setFullYear(d.getFullYear() - 543);
    d.setHours(0, 0, 0, 0);
    return d;
  }
  const str = String(val).trim();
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

  const totalDays = Math.max(0, Math.floor((today - lmp) / (1000 * 60 * 60 * 24)));
  const weeks = Math.floor(totalDays / 7);
  const days = totalDays % 7;

  const deadline = new Date(lmp);
  deadline.setDate(deadline.getDate() + 84); // 12 สัปดาห์

  const edc = new Date(lmp);
  edc.setDate(edc.getDate() + 280); // 40 สัปดาห์

  return {
    hasLmp: true,
    weeks,
    days,
    gaDisplay: `${weeks} สัปดาห์ ${days} วัน`,
    deadline12W: toLocalISODate(deadline),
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
