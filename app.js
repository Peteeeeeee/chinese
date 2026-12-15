    const FIREBASE_ROOT = "https://zuyin-f8797-default-rtdb.firebaseio.com";
    const AUDIO_BASE = "https://language.moe.gov.tw/001/Upload/files/site_content/M0001/juyin/html_ch/audio/";

    /* ---- Firebase Auth：學生自動匿名登入、後台用 email/密碼登入 ---- */
    const ADMIN_EMAIL = "sophiahsieh1214@gmail.com";
    const firebaseConfig = {
      apiKey: "AIzaSyBRL5vYdkdl9_lpqRb2vDFK4v2dZO7en7A",
      authDomain: "zuyin-f8797.firebaseapp.com",
      databaseURL: "https://zuyin-f8797-default-rtdb.firebaseio.com",
      projectId: "zuyin-f8797"
    };
    firebase.initializeApp(firebaseConfig);
    const fbAuth = firebase.auth();
    let currentIdToken = "";
    let loadStudentTasksCallId = 0;

    function withAuth(url) {
      if (!currentIdToken) return url;
      return url + (url.includes('?') ? '&' : '?') + 'auth=' + currentIdToken;
    }

    // 統一包一層 fetch：如果拿到 401(代表當下帶的登入權杖已經失效/還沒抓到)，
    // 就強制跟 Firebase 要一個全新的權杖再重打一次，避免偶發性的權杖過期/時機不對
    // 讓讀寫(尤其是完成狀態跟錄音)默默失敗。
    async function fetchWithAuthRetry(rawUrl, opts) {
      let resp = await fetch(withAuth(rawUrl), opts);
      if (resp.status === 401 && fbAuth.currentUser) {
        try {
          currentIdToken = await fbAuth.currentUser.getIdToken(true);
        } catch(e) {
          console.error('強制刷新登入權杖失敗:', e);
          return resp;
        }
        resp = await fetch(withAuth(rawUrl), opts);
      }
      return resp;
    }

    let authReadyResolve;
    const authReady = new Promise(resolve => { authReadyResolve = resolve; });
    let authReadyFired = false;

    fbAuth.onIdTokenChanged(async (user) => {
      if (user) {
        try { currentIdToken = await user.getIdToken(); } catch(e) { currentIdToken = ""; }
        if (!authReadyFired) { authReadyFired = true; authReadyResolve(); }
      } else {
        currentIdToken = "";
      }
    });

    // 讓所有訪客（學生）自動以匿名身份登入，才能讀寫自己的練習紀錄；不會跳出任何登入畫面
    fbAuth.signInAnonymously().catch((e) => console.error('匿名登入失敗:', e));


    const ZHUYIN_AUDIO_MAP = {
      'ㄅ':'F1','ㄆ':'F2','ㄇ':'F3','ㄈ':'F4','ㄉ':'F5','ㄊ':'F6','ㄋ':'F7','ㄌ':'F8','ㄍ':'F9','ㄎ':'F10',
      'ㄏ':'F11','ㄐ':'F12','ㄑ':'F13','ㄒ':'F14','ㄓ':'F15','ㄔ':'F16','ㄕ':'F17','ㄖ':'F18','ㄗ':'F19','ㄘ':'F20',
      'ㄙ':'F21','ㄚ':'F22','ㄛ':'F23','ㄜ':'F24','ㄝ':'F25','ㄞ':'F26','ㄟ':'F27','ㄠ':'F28','ㄡ':'F29','ㄢ':'F30',
      'ㄣ':'F31','ㄤ':'F32','ㄥ':'F33','ㄦ':'F34','ㄧ':'F35','ㄨ':'F36','ㄩ':'F37','ˊ':'F38','ˇ':'F39','ˋ':'F40','˙':'F41'
    };

    const audioCache = {};
    let audioCtx = null;
    let isAdmin = false;
    let currentStudent = "Evan"; 
    let studentsList = ["Evan"];
    let currentTasks = {};
    let taskKeysArr = [];
    let currentPracticeMode = 0; 

    let taskStatusMap = {}; 
    let taskWrongCountMap = {};
    let currentTaskId = null;
    let currentTaskText = "";
    let correctZhuyinAnswer = "";
    let flashcardIndex = 0;

    let isPart1Completed = false;
    let isPart2Completed = false;
    let isPart3Completed = false;

    let matchMatchedIds = new Set();
    let selectedWordCard = null;
    let selectedMeaningCard = null;

    let selectedDateObj = new Date(); 
    let currentWeekStartDate = new Date();

    // 虛擬輸入框核心數據狀態
    let virtualInputText = "";
    let virtualCursorPos = 0;

    // 錄音相關數據狀態
    let mediaRecorder = null;
    let audioChunks = [];
    let isRecording = false;
    let recordedAudioMap = {}; // taskId -> base64
    let teacherReviewsMap = {};

    function cleanFormat(str) { return str ? str.replace(/\s+/g, '').normalize('NFC') : ''; }

    // 比對答案用：去掉空白、一聲符號 ˉ，並忽略輕聲 ˙ 的位置(放在字前或字後都算對)
    function normalizeAnswer(str) {
      // 舊題目裡有些「ㄧ」誤打成國字「一」，學生用注音鍵盤打不出來，比對時視為同一個
      const s = cleanFormat(str).replace(/ˉ/g, '').replace(/一/g, 'ㄧ');
      const lightCount = (s.match(/˙/g) || []).length;
      return s.replace(/˙/g, '') + '|' + lightCount;
    }

    // 把 "2026-12-15" 當成「本地時間」的日期解析。
    // 直接 new Date("2026-12-15") 會被當成 UTC 午夜，在美國等 UTC 負時區會變成前一天。
    function parseDateStr(str) {
      const [y, m, d] = str.split('-').map(Number);
      return new Date(y, m - 1, d);
    }

    function escapeHtml(str) {
      return String(str == null ? '' : str).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
    }

    /* 拼音 → 注音 轉換(pinyin-pro 本身只會輸出拼音，沒有注音模式) */
    const PY_INITIALS = {b:'ㄅ',p:'ㄆ',m:'ㄇ',f:'ㄈ',d:'ㄉ',t:'ㄊ',n:'ㄋ',l:'ㄌ',g:'ㄍ',k:'ㄎ',h:'ㄏ',j:'ㄐ',q:'ㄑ',x:'ㄒ',zh:'ㄓ',ch:'ㄔ',sh:'ㄕ',r:'ㄖ',z:'ㄗ',c:'ㄘ',s:'ㄙ'};
    const PY_FINALS = {a:'ㄚ',o:'ㄛ',e:'ㄜ','ê':'ㄝ',ai:'ㄞ',ei:'ㄟ',ao:'ㄠ',ou:'ㄡ',an:'ㄢ',en:'ㄣ',ang:'ㄤ',eng:'ㄥ',er:'ㄦ',ong:'ㄨㄥ',
      i:'ㄧ',ia:'ㄧㄚ',ie:'ㄧㄝ',iao:'ㄧㄠ',iu:'ㄧㄡ',iou:'ㄧㄡ',ian:'ㄧㄢ',in:'ㄧㄣ',iang:'ㄧㄤ',ing:'ㄧㄥ',iong:'ㄩㄥ',io:'ㄧㄛ',
      u:'ㄨ',ua:'ㄨㄚ',uo:'ㄨㄛ',uai:'ㄨㄞ',ui:'ㄨㄟ',uei:'ㄨㄟ',uan:'ㄨㄢ',un:'ㄨㄣ',uen:'ㄨㄣ',uang:'ㄨㄤ',ueng:'ㄨㄥ',
      'ü':'ㄩ','üe':'ㄩㄝ','üan':'ㄩㄢ','ün':'ㄩㄣ'};
    const PY_TONES = {'1':'','2':'ˊ','3':'ˇ','4':'ˋ','5':'˙','0':'˙'};

    function pinyinSyllableToZhuyin(syl) {
      const m = /^([a-zü]+)([0-5])?$/.exec(String(syl).toLowerCase().replace(/v/g, 'ü'));
      if (!m) return '';
      let s = m[1]; const tone = m[2] || '1';
      if (['m','n','ng','hm','hng'].includes(s)) return '';
      if (s.startsWith('y')) s = (s === 'yi' || s === 'yin' || s === 'ying') ? s.slice(1) : (s.startsWith('yu') ? 'ü' + s.slice(2) : 'i' + s.slice(1));
      else if (s.startsWith('w')) s = (s === 'wu') ? 'u' : 'u' + s.slice(1);
      let ini = '';
      for (const k of ['zh','ch','sh']) if (s.startsWith(k)) { ini = k; break; }
      if (!ini && PY_INITIALS[s[0]] && s.length > 1) ini = s[0];
      let fin = s.slice(ini.length);
      if (['j','q','x'].includes(ini) && fin.startsWith('u')) fin = 'ü' + fin.slice(1);
      let z;
      if (fin === 'i' && ['zh','ch','sh','r','z','c','s'].includes(ini)) z = PY_INITIALS[ini];
      else { if (!(fin in PY_FINALS)) return ''; z = (ini ? PY_INITIALS[ini] : '') + PY_FINALS[fin]; }
      const t = PY_TONES[tone];
      return t === '˙' ? '˙' + z : z + t;
    }

    function textToZhuyin(text) {
      if (!text || !window.pinyinPro) return '';
      try {
        const syllables = window.pinyinPro.pinyin(text, { toneType: 'num', type: 'array', nonZh: 'removed' });
        return syllables.map(pinyinSyllableToZhuyin).join('');
      } catch (e) { console.error('textToZhuyin 失敗:', e); return ''; }
    }

    // 舊資料裡有些「注音」欄位其實存成了拼音(之前自動帶入的 bug)，偵測出來
    function looksLikePinyin(str) { return /[a-zA-Zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜü]/.test(str || ''); }
    function formatDateStr(d) {
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    }

    /* 渲染自製虛擬輸入框 */
    function renderCustomInput() {
      const box = document.getElementById('customInputBox');
      if(!box) return;
      box.innerHTML = '';

      if (virtualInputText.length === 0) {
        const cursor = document.createElement('span');
        cursor.className = 'custom-cursor';
        box.appendChild(cursor);
        
        const placeholder = document.createElement('span');
        placeholder.style.color = '#94a3b8';
        placeholder.style.fontSize = '16px';
        placeholder.style.letterSpacing = 'normal';
        placeholder.textContent = ' Tap the keyboard below...';
        box.appendChild(placeholder);
        return;
      }

      for (let i = 0; i <= virtualInputText.length; i++) {
        if (i === virtualCursorPos) {
          const cursor = document.createElement('span');
          cursor.className = 'custom-cursor';
          box.appendChild(cursor);
        }
        if (i < virtualInputText.length) {
          const charSpan = document.createElement('span');
          charSpan.className = 'custom-char-slot';
          charSpan.textContent = virtualInputText[i];
          const targetIndex = i + 1;
          charSpan.onclick = (e) => {
            e.stopPropagation();
            virtualCursorPos = targetIndex;
            renderCustomInput();
          };
          box.appendChild(charSpan);
        }
      }
    }

    function focusCustomInput(e) {
      virtualCursorPos = virtualInputText.length;
      renderCustomInput();
    }

    function virtualKeyPress(sym) {
      playZhuyinAudio(sym);
      virtualInputText = virtualInputText.substring(0, virtualCursorPos) + sym + virtualInputText.substring(virtualCursorPos);
      virtualCursorPos += sym.length;
      renderCustomInput();
      saveLocalProgress();
    }

    const PHYSICAL_KEY_MAP = {
      '1':'ㄅ','q':'ㄆ','a':'ㄇ','z':'ㄈ','2':'ㄉ','w':'ㄊ','s':'ㄋ','x':'ㄌ','e':'ㄍ','d':'ㄎ','c':'ㄏ',
      'r':'ㄐ','f':'ㄑ','v':'ㄒ','5':'ㄓ','t':'ㄔ','g':'ㄕ','b':'ㄖ','y':'ㄗ','h':'ㄘ','n':'ㄙ',
      'u':'ㄧ','j':'ㄨ','m':'ㄩ','8':'ㄚ','i':'ㄛ','k':'ㄜ',',':'ㄝ','9':'ㄞ','o':'ㄟ','l':'ㄠ','.':'ㄡ',
      '0':'ㄢ','p':'ㄣ',';':'ㄤ','/':'ㄥ','-':'ㄦ','6':'ˊ','3':'ˇ','4':'ˋ','7':'˙'
    };
    function handlePhysicalKey(e) {
      if (isAdmin || (currentPracticeMode !== 1 && currentPracticeMode !== 4) || e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (document.querySelector('.modal-overlay.active')) return;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (PHYSICAL_KEY_MAP[k]) { e.preventDefault(); virtualKeyPress(PHYSICAL_KEY_MAP[k]); }
      else if (k === 'Backspace') { e.preventDefault(); virtualKeyBackspace(); }
      else if (k === 'Enter') { e.preventDefault(); submitAnswer(); }
      else if (k === 'ArrowLeft') { e.preventDefault(); virtualCursorPos = Math.max(0, virtualCursorPos - 1); renderCustomInput(); }
      else if (k === 'ArrowRight') { e.preventDefault(); virtualCursorPos = Math.min(virtualInputText.length, virtualCursorPos + 1); renderCustomInput(); }
    }

    function virtualKeyBackspace() {
      if (virtualCursorPos > 0) {
        virtualInputText = virtualInputText.substring(0, virtualCursorPos - 1) + virtualInputText.substring(virtualCursorPos);
        virtualCursorPos--;
        renderCustomInput();
        saveLocalProgress();
      }
    }

    /* ================= 📚 課本自學模式 =================
       老師沒有發佈題目的日子，自動改用網站裡 course.json 的課本字庫，一次一課：
       Part 1 全部答對 → 解鎖下一課。學生的課本進度存在 studentCompletions/{學生}/course。
       作答進度、錄音以「課」為單位保存(course-<課號>)，隔天回來同一課的進度還在。 */
    let courseData = null;          // course.json 內容；null = 沒有字庫
    let courseLoadTried = false;
    let courseMode = false;         // 目前畫面是不是課本模式
    let courseState = { current: 0, unlocked: 0 };
    let courseStateFor = null;

    async function ensureCourseLoaded() {
      if (courseLoadTried) return courseData;
      courseLoadTried = true;
      try {
        const res = await fetch('course.json?v=20261215d', { cache: 'no-cache' });
        if (res.ok) {
          const data = await res.json();
          if (data && Array.isArray(data.lessons) && data.lessons.length) courseData = data;
        }
      } catch (e) { console.error('讀取課本字庫失敗:', e); }
      return courseData;
    }

    async function loadCourseState(student) {
      if (courseStateFor === student) return courseState;
      const start = Math.max(0, Math.min((courseData && courseData.startLesson) || 0, courseData.lessons.length - 1));
      let st = null;
      try {
        const res = await fetchWithAuthRetry(`${FIREBASE_ROOT}/studentCompletions/${encodeURIComponent(student)}/course.json`);
        if (res.ok) st = await res.json();
      } catch (e) { console.error('讀取課本進度失敗:', e); }
      const max = courseData.lessons.length - 1;
      courseState = {
        current: Math.min(max, st && Number.isInteger(st.current) ? st.current : start),
        unlocked: Math.min(max, st && Number.isInteger(st.unlocked) ? st.unlocked : start)
      };
      courseStateFor = student;
      return courseState;
    }

    async function saveCourseState() {
      try {
        const resp = await fetchWithAuthRetry(`${FIREBASE_ROOT}/studentCompletions/${encodeURIComponent(currentStudent)}/course.json`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(courseState)
        });
        if (!resp.ok) console.error('課本進度寫入失敗:', resp.status, await resp.text().catch(() => ''));
      } catch (e) { console.error('課本進度寫入發生例外:', e); }
    }

    function currentLesson() { return courseMode && courseData ? courseData.lessons[courseState.current] : null; }

    // 進度、錄音存放的範圍：每日任務用日期，課本模式用課號
    function progressScope() {
      const lesson = currentLesson();
      return lesson ? `course-${lesson.id}` : formatDateStr(selectedDateObj);
    }

    function lessonToTasks(lesson) {
      const tasks = {};
      lesson.words.forEach((w, i) => {
        tasks[`${lesson.id}-${String(i + 1).padStart(2, '0')}`] = { text: w.text, zhuyin: cleanFormat(w.zhuyin || ''), meaning: w.meaning || '' };
      });
      return tasks;
    }

    function renderCourseBanner() {
      const banner = document.getElementById('courseBanner');
      if (!banner) return;
      const lesson = currentLesson();
      if (!lesson) { banner.style.display = 'none'; return; }
      banner.style.display = 'block';
      const correct = taskKeysArr.filter(id => taskStatusMap[id] === 'correct').length;
      const options = courseData.lessons.slice(0, courseState.unlocked + 1)
        .map((l, i) => `<option value="${i}" ${i === courseState.current ? 'selected' : ''}>${escapeHtml(l.title)}</option>`).join('');
      const canGoNext = courseState.current < courseState.unlocked;
      const isLast = courseState.current === courseData.lessons.length - 1;
      banner.innerHTML = `
        <div style="font-weight:bold; color:#6d28d9; margin-bottom:6px;">📚 Self-study: ${escapeHtml(courseData.title || 'Textbook')}</div>
        <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
          <select id="courseLessonSelect" onchange="setCourseLesson(parseInt(this.value,10))" style="padding:4px 8px; border-radius:6px; font-weight:bold; max-width:100%;">${options}</select>
          <span style="font-size:13px; color:#475569;">✍️ ${correct} / ${taskKeysArr.length} correct</span>
          ${canGoNext ? `<button class="btn-primary" style="padding:4px 10px; font-size:13px;" onclick="setCourseLesson(${courseState.current + 1})">Next lesson ➡️</button>` : ''}
        </div>
        <div style="font-size:12px; color:#64748b; margin-top:4px;">${correct === taskKeysArr.length ? (isLast ? '🏆 You finished the whole book!' : '✅ Lesson done! Tap “Next lesson” when you are ready.') : 'Get every word right in Part 1 to unlock the next lesson.'}</div>`;
    }

    async function setCourseLesson(idx) {
      if (!courseData || idx < 0 || idx > courseState.unlocked) return;
      courseState.current = idx;
      await saveCourseState();
      loadStudentTasks();
    }

    async function completeCourseLesson() {
      const lesson = currentLesson();
      if (!lesson) return false;
      const hasNext = courseState.current < courseData.lessons.length - 1;
      if (hasNext && courseState.unlocked <= courseState.current) {
        courseState.unlocked = courseState.current + 1;
        await saveCourseState();
      }
      renderCourseBanner();
      return hasNext;
    }

    function getLocalStorageKey() {
      return `zuyin_practice_${currentStudent}_${progressScope()}`;
    }

    function saveLocalProgress() {
      if (!currentTaskId || currentPracticeMode === 4) return;
      const key = getLocalStorageKey();
      // 注意：錄音檔(base64)不放進 localStorage —— 瀏覽器本機儲存空間有限(通常 5~10MB)，
      // 錄音檔案案很容易就把配額塞爆，一旦寫入失敗會連 taskStatusMap 這些小資料也一起存不進去。
      // 錄音檔真正的保存靠 Firebase(uploadAudioToFirebase)，這裡只需要記住目前有錄過哪些字即可。
      const progressData = {
        currentTaskId,
        inputVal: virtualInputText,
        taskStatusMap,
        matchMatchedIds: Array.from(matchMatchedIds),
        recordedTaskIds: Object.keys(recordedAudioMap)
      };
      try {
        localStorage.setItem(key, JSON.stringify(progressData));
      } catch(e){
        console.error('saveLocalProgress 寫入 localStorage 失敗(可能容量已滿):', e);
      }
      scheduleProgressSync();
    }

    /* 作答進度同步到 Firebase：換手機/平板/瀏覽器也看得到每一題的 ✓ 和配對進度
       (localStorage 只存在單一瀏覽器裡) */
    let progressSyncTimer = null;
    function scheduleProgressSync() {
      const student = currentStudent, date = progressScope();
      const payload = { taskStatusMap: { ...taskStatusMap }, matchMatchedIds: Array.from(matchMatchedIds) };
      clearTimeout(progressSyncTimer);
      progressSyncTimer = setTimeout(async () => {
        try {
          const resp = await fetchWithAuthRetry(`${FIREBASE_ROOT}/studentCompletions/${encodeURIComponent(student)}/${date}/progress.json`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
          });
          if (!resp.ok) console.error('同步作答進度失敗:', resp.status, await resp.text().catch(() => ''));
        } catch (e) { console.error('同步作答進度發生例外:', e); }
      }, 800);
    }

    // 合併雲端進度：任一邊答對過就算答對、配對成功的取聯集
    function mergeRemoteProgress(remote) {
      if (!remote) return;
      const remoteStatus = remote.taskStatusMap || {};
      Object.keys(remoteStatus).forEach(id => {
        if (!currentTasks[id]) return;
        if (remoteStatus[id] === 'correct' || !taskStatusMap[id]) taskStatusMap[id] = remoteStatus[id];
      });
      (remote.matchMatchedIds || []).forEach(id => { if (currentTasks[id]) matchMatchedIds.add(id); });
    }

    function loadLocalProgress() {
      const key = getLocalStorageKey();
      const saved = localStorage.getItem(key);
      if (!saved) return null;
      try {
        const data = JSON.parse(saved);
        if (data.taskStatusMap) taskStatusMap = data.taskStatusMap;
        if (data.matchMatchedIds) matchMatchedIds = new Set(data.matchMatchedIds);
        // 相容舊版本(曾把整份錄音存在 localStorage)留下的資料
        if (data.recordedAudioMap) recordedAudioMap = { ...recordedAudioMap, ...data.recordedAudioMap };
        return data;
      } catch(e) { return null; }
    }

    function selectDeviceMode(mode) {
      document.body.className = `device-${mode}`;
      localStorage.setItem('preferredDeviceMode', mode);
      const icons = { mobile: '📱', tablet: '📱', desktop: '💻' };
      const labels = { mobile: 'Phone', tablet: 'Tablet', desktop: 'Desktop' };
      document.getElementById('currentDeviceIcon').textContent = icons[mode];
      document.getElementById('currentDeviceLabel').textContent = labels[mode];
      document.getElementById('deviceModal').classList.add('hidden');
    }

    function showDeviceSelectModal() { document.getElementById('deviceModal').classList.remove('hidden'); }

    function autoDetectDevice() {
      const saved = localStorage.getItem('preferredDeviceMode');
      if (saved) return selectDeviceMode(saved);
      const w = window.innerWidth;
      if (w >= 1024) selectDeviceMode('desktop');
      else if (w >= 600) selectDeviceMode('tablet');
      else selectDeviceMode('mobile');
      showDeviceSelectModal();
    }

    function playSfx(type) {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain); gain.connect(audioCtx.destination);

      if (type === 'correct') {
        const now = audioCtx.currentTime;
        osc.type = 'sine'; osc.frequency.setValueAtTime(659.25, now); osc.frequency.setValueAtTime(880, now + 0.12);
        gain.gain.setValueAtTime(0.3, now); gain.gain.exponentialRampToValueAtTime(0.01, now + 0.4);
        osc.start(now); osc.stop(now + 0.4);
      } else if (type === 'wrong') {
        const now = audioCtx.currentTime;
        osc.type = 'sawtooth'; osc.frequency.setValueAtTime(180, now); osc.frequency.setValueAtTime(140, now + 0.15);
        gain.gain.setValueAtTime(0.3, now); gain.gain.exponentialRampToValueAtTime(0.01, now + 0.35);
        osc.start(now); osc.stop(now + 0.35);
      }
    }

    async function init() {
      // 匿名登入失敗(網路不穩等)時不要讓整個頁面卡住：最多等 8 秒，公開資料照樣可以載入
      await Promise.race([authReady, new Promise(r => setTimeout(r, 8000))]);
      try { const last = localStorage.getItem('lastStudent'); if (last) currentStudent = last; } catch(e){}
      autoDetectDevice();
      document.addEventListener('keydown', handlePhysicalKey);
      const zyInput = document.getElementById('newTaskZhuyin');
      if (zyInput) zyInput.addEventListener('input', () => { zyInput.dataset.manual = zyInput.value.trim() ? '1' : ''; });
      Object.keys(ZHUYIN_AUDIO_MAP).forEach(sym => {
        try { audioCache[sym] = new Audio(AUDIO_BASE + ZHUYIN_AUDIO_MAP[sym] + ".WAV"); } catch(e){}
      });
      if (window.speechSynthesis) {
        window.speechSynthesis.getVoices();
        window.speechSynthesis.onvoiceschanged = () => window.speechSynthesis.getVoices();
      }
      
      const today = new Date();
      selectedDateObj = today;
      setWeekStartFromDate(today);

      document.getElementById('studentDatePicker').value = formatDateStr(today);
      document.getElementById('adminDatePicker').value = formatDateStr(today);

      await fetchStudentsList();
      await loadStudentTasks();
    }

    function setWeekStartFromDate(d) {
      const dayOfWeek = d.getDay(); 
      currentWeekStartDate = new Date(d);
      currentWeekStartDate.setDate(d.getDate() - dayOfWeek);
    }

    function changeWeek(offset) {
      currentWeekStartDate.setDate(currentWeekStartDate.getDate() + (offset * 7));
      renderWeekCalendar();
    }

    let renderCalendarCallId = 0;
    async function renderWeekCalendar() {
      const myCallId = ++renderCalendarCallId;
      const grid = document.getElementById('weekDaysGrid');
      const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      document.getElementById('weekTitle').textContent = `${currentWeekStartDate.getFullYear()}/${String(currentWeekStartDate.getMonth() + 1).padStart(2,'0')}`;

      // 先把 7 天的卡片畫出來(不用等網路)，完成狀態再一起非同步補上
      const days = [];
      const frag = document.createDocumentFragment();
      for (let i = 0; i < 7; i++) {
        const d = new Date(currentWeekStartDate);
        d.setDate(d.getDate() + i);
        const dateStr = formatDateStr(d);
        const card = document.createElement('div');
        card.className = `day-card ${dateStr === formatDateStr(selectedDateObj) ? 'active' : ''}`;
        card.onclick = () => selectCalendarDate(dateStr);
        card.innerHTML = `
          <div class="day-name">${dayNames[i]}</div>
          <div class="day-date">${d.getDate()}</div>
          <div class="day-status"></div>
        `;
        frag.appendChild(card);
        days.push({ dateStr, statusEl: card.querySelector('.day-status') });
      }
      grid.innerHTML = '';
      grid.appendChild(frag);

      const student = currentStudent;
      const results = await Promise.all(days.map(async ({ dateStr }) => {
        try {
          const compRes = await fetchWithAuthRetry(`${FIREBASE_ROOT}/studentCompletions/${encodeURIComponent(student)}/${dateStr}.json`);
          return compRes.ok ? await compRes.json() : null;
        } catch (e) { return null; }
      }));
      if (myCallId !== renderCalendarCallId) return; // 已經有更新的日曆重畫請求，這次結果作廢

      results.forEach((compData, i) => {
        const el = days[i].statusEl;
        if (!compData) return;
        if (compData.p1 && compData.p2 && compData.p3) { el.textContent = '🏆 All Clear'; el.classList.add('status-badge-complete'); }
        else if (compData.p1 || compData.p2 || compData.p3 || compData.rv) { el.textContent = '✅ Done'; el.classList.add('status-badge-part'); }
      });
      renderStudyStats(student, myCallId);
    }

    // 🔥 連續天數 + ✅ 累積天數(讓學生有累積的感覺)
    async function renderStudyStats(student, callId) {
      const el = document.getElementById('studyStats');
      if (!el) return;
      let days = {};
      try {
        const res = await fetchWithAuthRetry(`${FIREBASE_ROOT}/studentCompletions/${encodeURIComponent(student)}/days.json`);
        if (res.ok) days = (await res.json()) || {};
      } catch (e) { console.error('讀取練習日失敗:', e); }
      if (callId !== renderCalendarCallId) return;
      const total = Object.keys(days).length;
      // 今天還沒練不會中斷連續紀錄：從今天(或昨天)往回數
      let d = new Date(); if (!days[formatDateStr(d)]) d.setDate(d.getDate() - 1);
      let streak = 0;
      while (days[formatDateStr(d)]) { streak++; d.setDate(d.getDate() - 1); }
      el.textContent = total === 0
        ? '✨ Finish a part today to get your first ✅!'
        : `🔥 ${streak}-day streak · ✅ ${total} day${total > 1 ? 's' : ''} practiced`;
    }

    function selectCalendarDate(dateStr) {
      selectedDateObj = parseDateStr(dateStr);
      document.getElementById('studentDatePicker').value = dateStr;
      loadStudentTasks();
    }

    function syncDateFromPicker() {
      const val = document.getElementById('studentDatePicker').value;
      if (val) {
        selectedDateObj = parseDateStr(val);
        setWeekStartFromDate(selectedDateObj);
        loadStudentTasks();
      }
    }

    async function fetchStudentsList() {
      try {
        const res = await fetch(`${FIREBASE_ROOT}/students.json`);
        const data = await res.json();
        studentsList = (data && Array.isArray(data)) ? data : ["Evan"];
      } catch(e) { studentsList = ["Evan"]; }
      renderStudentDropdowns();
    }

    function renderStudentDropdowns() {
      const select = document.getElementById('studentSelect');
      const filter = document.getElementById('adminStudentFilter');
      select.innerHTML = "";
      filter.innerHTML = '<option value="ALL">全部學生彙總</option>';

      studentsList.forEach(name => {
        const opt = document.createElement('option'); opt.value = name; opt.textContent = name; select.appendChild(opt);
        const opt2 = document.createElement('option'); opt2.value = name; opt2.textContent = `👦 ${name} 的數據`; filter.appendChild(opt2);
      });
      if (!studentsList.includes(currentStudent)) currentStudent = studentsList[0] || "Evan";
      select.value = currentStudent;
      document.getElementById('targetPrompt').textContent = `👦 ${currentStudent}, enter Zhuyin for:`;
    }

    async function addNewStudent() {
      const name = prompt("Enter new student's name:");
      if (!name || !name.trim()) return;
      const cleanName = name.trim();
      if (/[.#$\[\]\/]/.test(cleanName)) return alert('Names cannot contain . # $ [ ] /');
      if (studentsList.includes(cleanName)) return alert('This student already exists!');
      const newList = [...studentsList, cleanName];
      try {
        const resp = await fetchWithAuthRetry(`${FIREBASE_ROOT}/students.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(newList) });
        if (!resp.ok) {
          console.error('addNewStudent 寫入失敗:', resp.status, await resp.text().catch(() => ''));
          return alert('Could not add the student. Only the teacher can add students (log in to Admin first).');
        }
      } catch (e) { console.error('addNewStudent 發生例外:', e); return alert('新增學生失敗，請檢查網路連線。'); }
      studentsList = newList;
      currentStudent = cleanName;
      try { localStorage.setItem('lastStudent', currentStudent); } catch(e){}
      renderStudentDropdowns(); loadStudentTasks();
    }

    function changeCurrentStudent() {
      currentStudent = document.getElementById('studentSelect').value;
      courseStateFor = null;
      try { localStorage.setItem('lastStudent', currentStudent); } catch(e){}
      document.getElementById('targetPrompt').textContent = `👦 ${currentStudent}, enter Zhuyin for:`;
      loadStudentTasks();
    }

    function handleAdminAccess() {
      if (isAdmin) {
        isAdmin = false;
        document.getElementById('adminView').classList.remove('active');
        document.getElementById('studentView').classList.add('active');
        document.getElementById('userSelectBar').style.display = 'flex';
        document.getElementById('toggleAdminBtn').textContent = "👑 Admin";
        document.getElementById('appTitle').textContent = "🎮 Learning Center";
        fbAuth.signOut().then(() => fbAuth.signInAnonymously()).catch(e => console.error('登出/重新匿名登入失敗:', e));
        loadStudentTasks();
      } else {
        document.getElementById('adminPwdInput').value = "";
        document.getElementById('adminPwdError').style.display = 'none';
        document.getElementById('adminLoginModal').classList.add('active');
        setTimeout(() => document.getElementById('adminPwdInput').focus(), 50);
      }
    }

    async function confirmAdminLogin() {
      const pwd = document.getElementById('adminPwdInput').value;
      const loginBtn = document.querySelector('#adminLoginModal .modal-btn');
      document.getElementById('adminPwdError').style.display = 'none';
      if (loginBtn) { loginBtn.disabled = true; loginBtn.textContent = "登入中..."; }
      try {
        await fbAuth.signInWithEmailAndPassword(ADMIN_EMAIL, pwd);
        document.getElementById('adminLoginModal').classList.remove('active');
        isAdmin = true;
        document.getElementById('studentView').classList.remove('active');
        document.getElementById('adminView').classList.add('active');
        document.getElementById('userSelectBar').style.display = 'none';
        document.getElementById('toggleAdminBtn').textContent = "🎮 切換回學生端";
        document.getElementById('appTitle').textContent = "👑 後台管理";
        loadAdminTasks();
      } catch (e) {
        console.error('後台登入失敗:', e);
        document.getElementById('adminPwdError').style.display = 'block';
        document.getElementById('adminPwdInput').value = "";
        document.getElementById('adminPwdInput').focus();
      } finally {
        if (loginBtn) { loginBtn.disabled = false; loginBtn.textContent = "登入"; }
      }
    }

    function switchPracticeMode(mode) {
      currentPracticeMode = mode;
      document.getElementById('btnMode0').classList.toggle('active', mode === 0);
      document.getElementById('btnMode1').classList.toggle('active', mode === 1);
      document.getElementById('btnMode2').classList.toggle('active', mode === 2);
      document.getElementById('btnMode3').classList.toggle('active', mode === 3);
      document.getElementById('btnMode4').classList.toggle('active', mode === 4);

      document.getElementById('practiceMode0').style.display = mode === 0 ? 'block' : 'none';
      document.getElementById('practiceMode1').style.display = mode === 1 ? 'block' : 'none';
      document.getElementById('practiceMode2').style.display = mode === 2 ? 'block' : 'none';
      document.getElementById('practiceMode3').style.display = mode === 3 ? 'block' : 'none';
      document.getElementById('practiceMode4').style.display = mode === 4 ? 'block' : 'none';

      // 輸入框和注音鍵盤只有一組：Part 1 和複習共用，切換時搬過去
      const answerArea = document.getElementById('sharedAnswerArea');
      const keyboard = document.getElementById('virtualKeyboard');
      if (mode === 4) {
        const slot = document.getElementById('reviewAnswerSlot');
        if (answerArea.parentNode !== slot) { slot.appendChild(answerArea); slot.appendChild(keyboard); }
        virtualInputText = ""; virtualCursorPos = 0; renderCustomInput();
        startReviewSession();
      } else if (mode === 1) {
        const p1 = document.getElementById('practiceMode1');
        const msg = document.getElementById('resultMessage');
        answerArea.style.display = ''; keyboard.style.display = '';
        if (answerArea.parentNode !== p1) { p1.insertBefore(answerArea, msg); p1.insertBefore(keyboard, msg); virtualInputText = ""; virtualCursorPos = 0; renderCustomInput(); }
      }

      if (mode === 0) updateFlashcardUI();
      if (mode === 2) initMatchGame();
      if (mode === 3) updatePart3UI();
    }

    function updateFlashcardUI() {
      if (taskKeysArr.length === 0) {
        document.getElementById('fcWord').textContent = "🎉 No words today";
        document.getElementById('fcZhuyin').textContent = "";
        document.getElementById('fcMeaning').textContent = "Take a break and come back tomorrow!";
        document.getElementById('cardProgress').textContent = "0 / 0";
        return;
      }
      document.getElementById('flashcard').classList.remove('flipped');
      const task = currentTasks[taskKeysArr[flashcardIndex]];
      document.getElementById('fcWord').textContent = task.text || "";
      document.getElementById('fcZhuyin').textContent = task.zhuyin || "";
      document.getElementById('fcMeaning').textContent = task.meaning || "No definition available";
      document.getElementById('cardProgress').textContent = `${flashcardIndex + 1} / ${taskKeysArr.length}`;
    }

    function toggleCardFlip() { document.getElementById('flashcard').classList.toggle('flipped'); }
    function prevFlashcard() { if (taskKeysArr.length > 0) { flashcardIndex = (flashcardIndex - 1 + taskKeysArr.length) % taskKeysArr.length; updateFlashcardUI(); } }
    function nextFlashcard() { if (taskKeysArr.length > 0) { flashcardIndex = (flashcardIndex + 1) % taskKeysArr.length; updateFlashcardUI(); } }

    function playCurrentCardTTS(side) {
      if (taskKeysArr.length === 0) return;
      const task = currentTasks[taskKeysArr[flashcardIndex]];
      speakTTS(side === 'front' ? task.text : (task.meaning || 'No definition available'));
    }

    function resetMatchGame() {
      if (!confirm('Clear your matching progress and start over?')) return;
      matchMatchedIds.clear();
      selectedWordCard = null; selectedMeaningCard = null;
      const msgEl = document.getElementById('matchResultMessage');
      if (msgEl) msgEl.textContent = '';
      saveLocalProgress();
      initMatchGame();
    }

    function initMatchGame() {
      const wordsCol = document.getElementById('wordsColumn');
      const meaningsCol = document.getElementById('meaningsColumn');
      const msgEl = document.getElementById('matchResultMessage');

      wordsCol.innerHTML = ''; meaningsCol.innerHTML = ''; msgEl.textContent = '';
      selectedWordCard = null; selectedMeaningCard = null;

      const validTasks = taskKeysArr.map(k => ({ id: k, ...currentTasks[k] })).filter(t => t.text && t.meaning);
      if (validTasks.length === 0) {
        wordsCol.innerHTML = '<div style="color:#64748b; padding:20px;">No matching tasks found!</div>';
        return;
      }

      const shuffle = arr => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
      const shuffledWords = shuffle(validTasks);
      const shuffledMeanings = shuffle(validTasks);

      shuffledWords.forEach(item => {
        const card = document.createElement('div');
        card.className = `match-card ${matchMatchedIds.has(item.id) ? 'matched' : ''}`;
        card.dataset.id = item.id;
        card.innerHTML = `<div>${escapeHtml(item.text)}</div><div style="font-size:12px; color:#64748b;">(${escapeHtml(item.zhuyin||'')})</div>`;
        card.onclick = () => selectWordCard(card);
        wordsCol.appendChild(card);
      });

      shuffledMeanings.forEach(item => {
        const card = document.createElement('div');
        card.className = `match-card ${matchMatchedIds.has(item.id) ? 'matched' : ''}`;
        card.dataset.id = item.id;
        card.innerHTML = `<div>📖 ${escapeHtml(item.meaning)}</div>`;
        card.onclick = () => selectMeaningCard(card);
        meaningsCol.appendChild(card);
      });
    }

    function selectWordCard(card) {
      if (card.classList.contains('matched')) return;
      if (selectedWordCard) selectedWordCard.classList.remove('selected');
      selectedWordCard = card; selectedWordCard.classList.add('selected');
      checkMatchPair();
    }

    function selectMeaningCard(card) {
      if (card.classList.contains('matched')) return;
      if (selectedMeaningCard) selectedMeaningCard.classList.remove('selected');
      selectedMeaningCard = card; selectedMeaningCard.classList.add('selected');
      checkMatchPair();
    }

    async function checkMatchPair() {
      if (!selectedWordCard || !selectedMeaningCard) return;

      const wordId = selectedWordCard.dataset.id;
      const meaningId = selectedMeaningCard.dataset.id;
      const card1 = selectedWordCard; const card2 = selectedMeaningCard;
      selectedWordCard = null; selectedMeaningCard = null;

      const selectedDate = formatDateStr(selectedDateObj);

      if (wordId === meaningId) {
        playSfx('correct');
        card1.classList.remove('selected'); card2.classList.remove('selected');
        card1.classList.add('matched'); card2.classList.add('matched');
        
        matchMatchedIds.add(wordId);
        saveLocalProgress();
        recordFirebaseStat(selectedDate, wordId, 'part2', 'correct');

        const validTasksCount = taskKeysArr.filter(k => currentTasks[k].text && currentTasks[k].meaning).length;
        if (matchMatchedIds.size === validTasksCount) {
          isPart2Completed = true;
          await saveCompletionToFirebase('p2', true);
          document.getElementById('badgePart2').style.display = 'inline-block';
          renderWeekCalendar();
          document.getElementById('modalTitle').textContent = `🎉 Great job, ${currentStudent}!`;
          document.getElementById('completionSummary').textContent = `You cleared all word matches!`;
          speakTTS(`Great job ${currentStudent}! You completed the matching game!`);
          setTimeout(() => document.getElementById('completionModal').classList.add('active'), 600);
        }
      } else {
        playSfx('wrong');
        card1.classList.remove('selected'); card2.classList.remove('selected');
        card1.classList.add('error-shake'); card2.classList.add('error-shake');
        recordFirebaseStat(selectedDate, wordId, 'part2', 'wrong');
        setTimeout(() => { card1.classList.remove('error-shake'); card2.classList.remove('error-shake'); }, 400);
      }
    }

    /* Part 3 錄音邏輯及介面更新 */
    function updatePart3UI() {
      if (!currentTaskId || !currentTasks[currentTaskId]) {
        document.getElementById('displayWordPart3').textContent = "🎉 No words today";
        document.getElementById('displayZhuyinPart3').textContent = '';
        // 沒有題目時，把上一個日期留下的「Re-record / saved」狀態清掉，錄音鈕也停用
        document.getElementById('audioPlaybackBox').style.display = 'none';
        document.getElementById('recBtn').classList.remove('recording');
        document.getElementById('recBtn').disabled = true;
        document.getElementById('recIcon').textContent = '🎙️';
        document.getElementById('recText').textContent = 'Start Recording';
        document.getElementById('recStatus').textContent = 'Nothing to record today';
        return;
      }
      document.getElementById('recBtn').disabled = false;
      document.getElementById('displayWordPart3').textContent = currentTasks[currentTaskId].text;
      document.getElementById('displayZhuyinPart3').textContent = currentTasks[currentTaskId].zhuyin || '';

      const audioPlaybackBox = document.getElementById('audioPlaybackBox');
      const recordingPlayer = document.getElementById('myRecordingPlayer');
      const hasRecording = !!recordedAudioMap[currentTaskId];
      if (hasRecording) {
        audioPlaybackBox.style.display = 'block';
        if (recordingPlayer) {
          recordingPlayer.pause();
          recordingPlayer.src = recordedAudioMap[currentTaskId];
        }
      } else {
        audioPlaybackBox.style.display = 'none';
        if (recordingPlayer) {
          recordingPlayer.pause();
          recordingPlayer.removeAttribute('src');
          recordingPlayer.load();
        }
      }

      // 每次切換到新的字，錄音按鈕狀態要跟著這個字有沒有錄過音重設，
      // 不然會沿用上一個字錄完之後留下的「Re-record」字樣
      if (!isRecording) {
        document.getElementById('recBtn').classList.remove('recording');
        document.getElementById('recIcon').textContent = '🎙️';
        document.getElementById('recText').textContent = hasRecording ? 'Re-record' : 'Start Recording';
        document.getElementById('recStatus').textContent = hasRecording ? '✅ Recording saved. Tap to re-record.' : 'Press red button to start';
      }
    }

    function playWordTTSPart3() {
      if (currentTaskId && currentTasks[currentTaskId]) {
        speakTTS(currentTasks[currentTaskId].text);
      }
    }

    const MAX_RECORDING_MS = 20000;
    let recordingTimer = null;

    function stopRecording() {
      if (!isRecording || !mediaRecorder) return;
      clearTimeout(recordingTimer);
      isRecording = false;
      try { mediaRecorder.stop(); } catch(e) { console.error('停止錄音失敗:', e); }
      mediaRecorder.stream.getTracks().forEach(track => track.stop());
      document.getElementById('recBtn').classList.remove('recording');
      document.getElementById('recIcon').textContent = "🎙️";
      document.getElementById('recText').textContent = "Re-record";
      document.getElementById('recStatus').textContent = "⏳ Saving...";
    }

    async function toggleRecording() {
      if (isRecording) return stopRecording();
      if (!currentTaskId) return;
      if (!window.MediaRecorder || !navigator.mediaDevices) {
        return alert("This browser can't record audio. Please use the latest Chrome or Safari.");
      }
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch(e) {
        console.error('getUserMedia 失敗:', e);
        return alert("Can't use the microphone. Please allow microphone access for this browser.");
      }
      // 錄音開始時就記住是哪個字，避免錄完前切換題目導致錄音存到別的字
      const recordingTaskId = currentTaskId;
      mediaRecorder = new MediaRecorder(stream);
      audioChunks = [];

      mediaRecorder.ondataavailable = e => { if (e.data.size > 0) audioChunks.push(e.data); };
      mediaRecorder.onstop = () => {
        // iPad/Safari 錄出來是 audio/mp4，不能硬寫成 webm，不然在 iPad 上會播不出來
        const mime = mediaRecorder.mimeType || (audioChunks[0] && audioChunks[0].type) || 'audio/webm';
        const audioBlob = new Blob(audioChunks, { type: mime });
        const reader = new FileReader();
        reader.onloadend = async () => {
          const ok = await uploadAudioToFirebase(recordingTaskId, reader.result);
          if (currentTaskId === recordingTaskId) updatePart3UI();
          renderTaskChip('taskSelectorPart3', recordingTaskId, taskKeysArr.indexOf(recordingTaskId), currentTasks[recordingTaskId]);
          document.getElementById('recStatus').textContent = ok
            ? "✅ Recording saved successfully!"
            : "⚠️ Upload failed — check your internet and record again.";
          await checkPart3Completion();
          if (!isPart3Completed) setTimeout(autoNextPart3Task, 900);
        };
        reader.readAsDataURL(audioBlob);
      };

      mediaRecorder.start();
      isRecording = true;
      recordingTimer = setTimeout(stopRecording, MAX_RECORDING_MS); // 忘記按停止時自動停，避免檔案過大
      document.getElementById('recBtn').classList.add('recording');
      document.getElementById('recIcon').textContent = "⏹️";
      document.getElementById('recText').textContent = "Stop Recording";
      document.getElementById('recStatus').textContent = "🔴 Recording... Click to finish.";
    }

    async function uploadAudioToFirebase(taskId, base64Audio) {
      const selectedDate = progressScope();
      recordedAudioMap[taskId] = base64Audio;
      saveLocalProgress();

      try {
        const resp = await fetchWithAuthRetry(`${FIREBASE_ROOT}/studentAudio/${currentStudent}/${selectedDate}/${taskId}.json`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(base64Audio)
        });
        if (!resp.ok) {
          const errBody = await resp.text().catch(() => '');
          console.error('uploadAudioToFirebase 寫入失敗:', resp.status, errBody);
          return false;
        }
        return true;
      } catch(e) {
        console.error("Audio sync failed, saved locally", e);
        return false;
      }
    }

    async function loadAudioFromFirebase() {
      const selectedDate = progressScope();
      loadLocalProgress();

      try {
        const res = await fetchWithAuthRetry(`${FIREBASE_ROOT}/studentAudio/${currentStudent}/${selectedDate}.json`);
        const firebaseAudios = await res.json();
        if (firebaseAudios && typeof firebaseAudios === 'object') {
          recordedAudioMap = { ...recordedAudioMap, ...firebaseAudios };
          saveLocalProgress();
        }
      } catch(e){}
    }

    function playMyRecording() {
      if (currentTaskId && recordedAudioMap[currentTaskId]) {
        const audio = new Audio(recordedAudioMap[currentTaskId]);
        audio.play();
      }
    }

    async function checkPart3Completion() {
      if (taskKeysArr.length > 0 && taskKeysArr.every(id => recordedAudioMap[id])) {
        isPart3Completed = true;
        await saveCompletionToFirebase('p3', true);
        document.getElementById('badgePart3').style.display = 'inline-block';
        renderWeekCalendar();
        document.getElementById('modalTitle').textContent = `🎉 Fantastic Voice, ${currentStudent}!`;
        document.getElementById('completionSummary').textContent = `You finished all speaking tasks!`;
        speakTTS(`Awesome ${currentStudent}! All words recorded!`);
        setTimeout(() => document.getElementById('completionModal').classList.add('active'), 600);
      }
    }

    // 記錄「有完成練習的日子」：給日曆打勾、連續天數和累積天數用
    async function markStudyDay() {
      try {
        await fetchWithAuthRetry(`${FIREBASE_ROOT}/studentCompletions/${encodeURIComponent(currentStudent)}/days/${todayStr()}.json`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: 'true'
        });
      } catch (e) { console.error('記錄練習日失敗:', e); }
    }

    async function saveCompletionToFirebase(partKey, isDone) {
      markStudyDay();
      const scopes = [formatDateStr(selectedDateObj)];       // 日期：給日曆顯示 ✅ Done
      if (currentLesson()) scopes.push(progressScope());     // 課號：隔天回來同一課也知道做完了
      for (const scope of scopes) {
        try {
          const resp = await fetchWithAuthRetry(`${FIREBASE_ROOT}/studentCompletions/${encodeURIComponent(currentStudent)}/${scope}/${partKey}.json`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(isDone)
          });
          if (!resp.ok) {
            const errBody = await resp.text().catch(() => '');
            console.error('saveCompletionToFirebase 寫入失敗:', resp.status, errBody);
          }
        } catch(e){ console.error('saveCompletionToFirebase 發生例外:', e); }
      }
    }

    async function recordFirebaseStat(date, taskId, partKey, field) {
      if (courseMode) return; // 課本模式的題目不在 dailyTasks 裡，不寫統計(避免在後台產生空白題目)
      try {
        // 用 Firebase 伺服器端的 increment，不會因為兩次點太快而少算
        const resp = await fetchWithAuthRetry(`${FIREBASE_ROOT}/dailyTasks/${date}/${taskId}/studentStats/${encodeURIComponent(currentStudent)}/${partKey}_${field}.json`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ '.sv': { increment: 1 } })
        });
        if (!resp.ok) {
          const errBody = await resp.text().catch(() => '');
          console.error('recordFirebaseStat 寫入失敗:', resp.status, errBody);
        }
      } catch(e){ console.error('recordFirebaseStat 發生例外:', e); }
    }

    async function loadStudentTasks() {
      const selectedDate = formatDateStr(selectedDateObj);
      const selectorPart1 = document.getElementById('taskSelectorPart1');
      const selectorPart3 = document.getElementById('taskSelectorPart3');

      document.getElementById('fcWord').textContent = "Loading...";
      document.getElementById('fcZhuyin').textContent = "";
      document.getElementById('fcMeaning').textContent = "";
      document.getElementById('displayWord').textContent = "Loading...";
      document.getElementById('displayWordPart3').textContent = "Loading...";
      if (selectorPart1) selectorPart1.innerHTML = "<span style='color:#64748b; font-size:13px;'>Loading...</span>";
      if (selectorPart3) selectorPart3.innerHTML = "<span style='color:#64748b; font-size:13px;'>Loading...</span>";

      const myLoadCallId = ++loadStudentTasksCallId;
      try {
        const res = await fetch(`${FIREBASE_ROOT}/dailyTasks/${selectedDate}.json`);
        let data = await res.json() || {};
        if (myLoadCallId !== loadStudentTasksCallId) return; // 有更新的讀取請求已經開始，這次讀取的結果已經過期，放棄套用

        // 老師這天沒有出題 → 改用課本字庫(如果網站上有 course.json)
        courseMode = false;
        if (Object.keys(data).length === 0 && await ensureCourseLoaded()) {
          await loadCourseState(currentStudent);
          if (myLoadCallId !== loadStudentTasksCallId) return;
          courseMode = true;
          data = lessonToTasks(courseData.lessons[courseState.current]);
        }
        // 舊題目的「注音」欄如果其實是拼音(之前自動帶入的 bug)，學生端先臨時換成正確注音，避免怎麼答都錯
        Object.values(data).forEach(t => {
          if (t && t.text && looksLikePinyin(t.zhuyin)) {
            const fixed = textToZhuyin(t.text);
            if (fixed) t.zhuyin = fixed;
          }
        });
        currentTasks = data; taskKeysArr = Object.keys(data);
        let remoteProgress = null;
        taskStatusMap = {}; taskWrongCountMap = {}; matchMatchedIds.clear(); recordedAudioMap = {};

        try {
          const compRes = await fetchWithAuthRetry(`${FIREBASE_ROOT}/studentCompletions/${encodeURIComponent(currentStudent)}/${progressScope()}.json`);
          const compData = await compRes.json() || {};
          remoteProgress = compData.progress || null;
          isPart1Completed = !!compData.p1;
          isPart2Completed = !!compData.p2;
          isPart3Completed = !!compData.p3;
        } catch(e){ isPart1Completed = false; isPart2Completed = false; isPart3Completed = false; }

        await loadAudioFromFirebase();
        loadSrsData(); // 不用等：複習資料在背景載入
        const savedProgress = loadLocalProgress();
        mergeRemoteProgress(remoteProgress);

        document.getElementById('badgePart1').style.display = isPart1Completed ? 'inline-block' : 'none';
        document.getElementById('badgePart2').style.display = isPart2Completed ? 'inline-block' : 'none';
        document.getElementById('badgePart3').style.display = isPart3Completed ? 'inline-block' : 'none';

        if (myLoadCallId !== loadStudentTasksCallId) return; // 期間又有更新的讀取請求開始了，這次結果已經過期

        renderWeekCalendar();

        if (selectorPart1) selectorPart1.innerHTML = "";
        if (selectorPart3) selectorPart3.innerHTML = "";

        if (taskKeysArr.length === 0) {
          if (selectorPart1) selectorPart1.innerHTML = "<span style='color:#64748b; font-size:13px;'>🎉 No words today</span>";
          if (selectorPart3) selectorPart3.innerHTML = "<span style='color:#64748b; font-size:13px;'>🎉 No words today</span>";
          document.getElementById('displayWord').textContent = "🎉 No words today";
          document.getElementById('displayWordPart3').textContent = "🎉 No words today";
          currentTaskId = null; 
          virtualInputText = ""; virtualCursorPos = 0;
          renderCustomInput();
          updateFlashcardUI();
          if (currentPracticeMode === 2) initMatchGame();
          if (currentPracticeMode === 3) updatePart3UI();
          renderCourseBanner();
          return;
        }

        taskKeysArr.forEach((id, idx) => {
          renderTaskChip('taskSelectorPart1', id, idx, data[id]);
          renderTaskChip('taskSelectorPart3', id, idx, data[id]);
        });
        
        let targetTaskId = taskKeysArr[0];
        if (savedProgress && savedProgress.currentTaskId && currentTasks[savedProgress.currentTaskId]) {
          targetTaskId = savedProgress.currentTaskId;
        }

        selectTask(targetTaskId);

        if (savedProgress && savedProgress.inputVal) {
          virtualInputText = savedProgress.inputVal;
          virtualCursorPos = virtualInputText.length;
          renderCustomInput();
        }

        flashcardIndex = 0; 
        switchPracticeMode(currentPracticeMode);
        renderCourseBanner();

      } catch(e){
        console.error('loadStudentTasks failed:', e);
        document.getElementById('fcWord').textContent = "⚠️ Could not load";
        document.getElementById('fcZhuyin').textContent = "";
        document.getElementById('fcMeaning').textContent = "Please check your internet and refresh the page.";
        document.getElementById('displayWord').textContent = "⚠️ Could not load";
        document.getElementById('displayWordPart3').textContent = "⚠️ Could not load";
        if (selectorPart1) selectorPart1.innerHTML = "<span style='color:#dc2626; font-size:13px;'>⚠️ Could not load. Please refresh the page.</span>";
        if (selectorPart3) selectorPart3.innerHTML = "<span style='color:#dc2626; font-size:13px;'>⚠️ Could not load. Please refresh the page.</span>";
      }
    }

    function renderTaskChip(containerId, id, idx, taskData) {
      const selectorEl = document.getElementById(containerId);
      if(!selectorEl) return;

      let chip = selectorEl.querySelector(`#chip-${containerId}-${id}`) || document.createElement('div');
      chip.id = `chip-${containerId}-${id}`; if (!chip.parentNode) selectorEl.appendChild(chip);

      const status = taskStatusMap[id];
      let statusHtml = '';
      if (containerId === 'taskSelectorPart1') {
        statusHtml = status === 'correct' ? '<span style="color:#16a34a;">✓</span>' : status === 'wrong' ? '<span style="color:#dc2626;">✗</span>' : '';
      } else if (containerId === 'taskSelectorPart3') {
        statusHtml = recordedAudioMap[id] ? '<span style="color:#16a34a;">🎙️</span>' : '';
      }

      chip.className = `task-chip ${id === currentTaskId ? 'active' : ''}`;
      chip.innerHTML = `<span>${idx + 1}. ${escapeHtml(taskData.text)}</span> ${statusHtml}`;
      chip.onclick = () => selectTask(id);
    }

    function selectTask(id) {
      if (isRecording) {
        document.getElementById('recStatus').textContent = '⏹️ Stop recording first, then switch words.';
        return;
      }
      currentTaskId = id;
      taskKeysArr.forEach((k, idx) => {
        renderTaskChip('taskSelectorPart1', k, idx, currentTasks[k]);
        renderTaskChip('taskSelectorPart3', k, idx, currentTasks[k]);
      });

      currentTaskText = currentTasks[id].text;
      document.getElementById('displayWord').textContent = currentTaskText;
      correctZhuyinAnswer = cleanFormat(currentTasks[id].zhuyin || "");

      const meaningEl = document.getElementById('meaningDisplay');
      if (taskStatusMap[id] === 'correct' && currentTasks[id].meaning) {
        meaningEl.innerHTML = `📖 <b>Meaning:</b> ${escapeHtml(currentTasks[id].meaning)}`;
        meaningEl.classList.add('active');
      } else meaningEl.classList.remove('active');

      virtualInputText = ""; virtualCursorPos = 0;
      renderCustomInput();
      document.getElementById('resultMessage').textContent = "";
      updatePart3UI();
      saveLocalProgress();
    }

    async function checkAnswer() {
      const msgEl = document.getElementById('resultMessage');
      if (!virtualInputText || !currentTaskId) return msgEl.textContent = "⚠️ Please enter Zhuyin first!";
      const selectedDate = formatDateStr(selectedDateObj);
      const isCorrect = (normalizeAnswer(virtualInputText) === normalizeAnswer(correctZhuyinAnswer));

      if (isCorrect) {
        playSfx('correct'); msgEl.className = "message success"; msgEl.innerHTML = "🎉 Excellent! Correct!";
        taskStatusMap[currentTaskId] = 'correct'; recordFirebaseStat(selectedDate, currentTaskId, 'part1', 'correct');
        srsRecordAttempt(currentTasks[currentTaskId], true);
        saveLocalProgress();

        if (currentTasks[currentTaskId].meaning) {
          const meaningEl = document.getElementById('meaningDisplay');
          meaningEl.innerHTML = `📖 <b>Meaning:</b> ${escapeHtml(currentTasks[currentTaskId].meaning)}`;
          meaningEl.classList.add('active');
        }

        renderTaskChip('taskSelectorPart1', currentTaskId, taskKeysArr.indexOf(currentTaskId), currentTasks[currentTaskId]);
        renderCourseBanner();

        if (taskKeysArr.every(id => taskStatusMap[id] === 'correct')) {
          isPart1Completed = true;
          await saveCompletionToFirebase('p1', true);
          document.getElementById('badgePart1').style.display = 'inline-block';
          renderWeekCalendar();
          document.getElementById('modalTitle').textContent = `🎉 Awesome, ${currentStudent}!`;
          document.getElementById('completionSummary').textContent = `You completed all Zhuyin tasks!`;
          if (courseMode) {
            const hasNext = await completeCourseLesson();
            document.getElementById('completionSummary').textContent = hasNext
              ? `Lesson complete! The next lesson is unlocked 🔓`
              : `You finished the whole book! 🏆`;
          }
          speakTTS(`Awesome ${currentStudent}! You got all the answers right!`);
          setTimeout(() => document.getElementById('completionModal').classList.add('active'), 600);
        } else {
          setTimeout(autoNextTask, 1000);
        }
      } else {
        playSfx('wrong'); msgEl.className = "message error"; taskStatusMap[currentTaskId] = 'wrong';
        recordFirebaseStat(selectedDate, currentTaskId, 'part1', 'wrong');
        srsRecordAttempt(currentTasks[currentTaskId], false);
        taskWrongCountMap[currentTaskId] = (taskWrongCountMap[currentTaskId] || 0) + 1;
        msgEl.innerHTML = taskWrongCountMap[currentTaskId] === 1 ? `❌ Not quite, try again!` : `❌ Incorrect!<br><button class="btn-show-answer" onclick="revealAnswer()">💡 Show Answer</button>`;
        renderTaskChip('taskSelectorPart1', currentTaskId, taskKeysArr.indexOf(currentTaskId), currentTasks[currentTaskId]);
        saveLocalProgress();
      }
    }

    function autoNextTask() {
      const currIdx = taskKeysArr.indexOf(currentTaskId);
      for (let i = currIdx + 1; i < taskKeysArr.length; i++) if (taskStatusMap[taskKeysArr[i]] !== 'correct') return selectTask(taskKeysArr[i]);
      for (let i = 0; i < currIdx; i++) if (taskStatusMap[taskKeysArr[i]] !== 'correct') return selectTask(taskKeysArr[i]);
    }

    function autoNextPart3Task() {
      if (currentPracticeMode !== 3) return;
      const currIdx = taskKeysArr.indexOf(currentTaskId);
      for (let i = currIdx + 1; i < taskKeysArr.length; i++) if (!recordedAudioMap[taskKeysArr[i]]) return selectTask(taskKeysArr[i]);
      for (let i = 0; i < currIdx; i++) if (!recordedAudioMap[taskKeysArr[i]]) return selectTask(taskKeysArr[i]);
    }

    function revealAnswer() { document.getElementById('resultMessage').innerHTML = `💡 Answer: <b>${escapeHtml(correctZhuyinAnswer)}</b>`; }
    function playZhuyinAudio(sym) { if (audioCache[sym]) { audioCache[sym].currentTime = 0; audioCache[sym].play().catch(() => speakTTS(sym)); } else speakTTS(sym); }
    
    function speakTTS(text) {
      if (!text) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      const isEnglish = /[a-zA-Z]/.test(text);

      if (isEnglish) {
        u.lang = 'en-US'; u.rate = 0.95; 
        const voices = window.speechSynthesis.getVoices();
        const preferredUsVoice = voices.find(v => v.lang.includes('en') && (v.name.includes('Google') || v.name.includes('Samantha') || v.name.includes('Natural') || v.name.includes('US')));
        if (preferredUsVoice) u.voice = preferredUsVoice;
      } else {
        u.lang = 'zh-TW'; u.rate = 0.45; 
      }
      window.speechSynthesis.speak(u);
    }

    function playWordTTS() { if (currentTaskText) speakTTS(currentTaskText); }
    function closeModal(id) { document.getElementById(id).classList.remove('active'); }

    let editingTaskId = null;

    // 後台寫入共用：失敗時跳出提示，而不是默默沒存到
    async function adminWrite(url, opts, actionName) {
      try {
        const resp = await fetchWithAuthRetry(url, opts);
        if (!resp.ok) {
          console.error(`${actionName} 失敗:`, resp.status, await resp.text().catch(() => ''));
          alert(`${actionName}失敗(${resp.status})，可能是登入過期，請重新登入後台再試一次。`);
          return false;
        }
        return true;
      } catch (e) {
        console.error(`${actionName} 發生例外:`, e);
        alert(`${actionName}失敗，請檢查網路連線。`);
        return false;
      }
    }

    /* 後台管理數據載入 */
    async function loadAdminTasks() {
      const date = document.getElementById('adminDatePicker').value;
      const selectedFilter = document.getElementById('adminStudentFilter').value;
      if (!date) return;

      const listEl = document.getElementById('adminTaskList');
      listEl.innerHTML = "<li>載入中...</li>";

      try {
        const res = await fetch(`${FIREBASE_ROOT}/dailyTasks/${date}.json`);
        const data = await res.json() || {};
        currentTasks = data; listEl.innerHTML = "";
        const keys = Object.keys(data);

        if (keys.length === 0) return listEl.innerHTML = "<li style='color:#64748b;'>無任務！</li>";

        keys.forEach((id, index) => {
          const item = data[id];
          let p1_c = 0, p1_w = 0, p2_c = 0, p2_w = 0;

          if (item.studentStats) {
            if (selectedFilter === "ALL") {
              Object.keys(item.studentStats).forEach(st => {
                p1_c += item.studentStats[st].part1_correct || 0;
                p1_w += item.studentStats[st].part1_wrong || 0;
                p2_c += item.studentStats[st].part2_correct || 0;
                p2_w += item.studentStats[st].part2_wrong || 0;
              });
            } else if (item.studentStats[selectedFilter]) {
              p1_c = item.studentStats[selectedFilter].part1_correct || 0;
              p1_w = item.studentStats[selectedFilter].part1_wrong || 0;
              p2_c = item.studentStats[selectedFilter].part2_correct || 0;
              p2_w = item.studentStats[selectedFilter].part2_wrong || 0;
            }
          }

          const li = document.createElement('li');
          li.className = 'task-item';
          li.innerHTML = `
            <div style="display:flex; align-items:center; gap:8px;">
              <input type="checkbox" class="task-checkbox" data-id="${id}">
              <div>
                <b>${index + 1}. ${escapeHtml(item.text)}</b> <span style="font-size:12px; color:#64748b;">(${escapeHtml(item.zhuyin || '未設定')})</span>
                ${looksLikePinyin(item.zhuyin) ? `<span style="font-size:11px; color:#dc2626; font-weight:bold;">⚠️ 注音欄是拼音，學生端暫時自動轉成「${escapeHtml(textToZhuyin(item.text))}」，請按編輯確認</span>` : ''}
                <br><span style="font-size:12px; color:#475569;">📖 ${escapeHtml(item.meaning || '無解釋')}</span>
                <div style="margin-top:4px;">
                  <span style="font-size:11px; font-weight:bold; color:#475569;">Part 1 (注音):</span>
                  <span class="stat-badge badge-correct">對:${p1_c}</span><span class="stat-badge badge-wrong">錯:${p1_w}</span> | 
                  <span style="font-size:11px; font-weight:bold; color:#475569;">Part 2 (消消樂):</span>
                  <span class="stat-badge badge-correct">配對:${p2_c}</span><span class="stat-badge badge-wrong">錯:${p2_w}</span>
                </div>
              </div>
            </div>
            <div>
              <button class="btn-edit" onclick="openTaskEdit('${id}')">✏️ 編輯</button>
              <button class="btn-del" onclick="deleteTask('${id}')">刪除</button>
            </div>
          `;
          listEl.appendChild(li);
        });
      } catch(e){
        console.error('loadAdminTasks failed:', e);
        listEl.innerHTML = "<li style='color:#dc2626;'>⚠️ 載入失敗，請檢查網路後重新選擇日期</li>";
      }
    }

    function toggleSelectAll(masterCb) { document.querySelectorAll('.task-checkbox').forEach(cb => cb.checked = masterCb.checked); }

    async function deleteSelectedTasks() {
      const cbs = document.querySelectorAll('.task-checkbox:checked');
      if (cbs.length === 0) return alert("請勾選要刪除的題目！");
      if (!confirm(`確定要刪除選取的 ${cbs.length} 筆題目嗎？`)) return;

      const date = document.getElementById('adminDatePicker').value;
      // 一次送出：用 PATCH 把要刪的題目設成 null
      const updates = {};
      Array.from(cbs).forEach(cb => { updates[cb.dataset.id] = null; });
      await adminWrite(`${FIREBASE_ROOT}/dailyTasks/${date}.json`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(updates) }, '刪除題目');
      document.getElementById('selectAllCheckbox').checked = false;
      loadAdminTasks();
    }

    function openTaskEdit(taskId) {
      editingTaskId = taskId; const task = currentTasks[taskId]; if (!task) return;
      document.getElementById('editTaskText').value = task.text || "";
      document.getElementById('editTaskZhuyin').value = looksLikePinyin(task.zhuyin) ? textToZhuyin(task.text) : (task.zhuyin || "");
      document.getElementById('editTaskMeaning').value = task.meaning || "";
      document.getElementById('editModal').classList.add('active');
    }

    async function saveTaskEdit() {
      if (!editingTaskId) return;
      const date = document.getElementById('adminDatePicker').value;
      const ok = await adminWrite(`${FIREBASE_ROOT}/dailyTasks/${date}/${editingTaskId}.json`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: document.getElementById('editTaskText').value.trim(),
          zhuyin: cleanFormat(document.getElementById('editTaskZhuyin').value.trim()),
          meaning: document.getElementById('editTaskMeaning').value.trim()
        })
      }, '儲存編輯');
      if (ok) { closeModal('editModal'); loadAdminTasks(); }
    }

    async function addTask() {
      const date = document.getElementById('adminDatePicker').value;
      const text = document.getElementById('newTaskInput').value.trim();
      const zhuyin = cleanFormat(document.getElementById('newTaskZhuyin').value.trim());
      const meaning = document.getElementById('newTaskMeaning').value.trim();
      if (!text || !zhuyin) return alert("請填寫詞語與注音！");
      if (looksLikePinyin(zhuyin)) return alert("注音欄裡有英文字母/拼音，請改成注音符號！");

      const ok = await adminWrite(`${FIREBASE_ROOT}/dailyTasks/${date}.json`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, zhuyin, meaning, timestamp: Date.now() })
      }, '新增任務');
      if (!ok) return;
      const zyInput = document.getElementById('newTaskZhuyin');
      document.getElementById('newTaskInput').value = ""; zyInput.value = ""; zyInput.dataset.manual = ""; document.getElementById('newTaskMeaning').value = "";
      loadAdminTasks();
    }

    // 每行：詞語 + 注音(可省略) + 意思。欄位之間用 Tab(從 Excel 複製)、兩個以上空格或逗號分隔。
    // 意思欄裡如果有逗號(例如英文解釋 "sweet, red fruit")會完整保留。
    function parseBatchLine(line) {
      const trimmed = line.trim();
      if (!trimmed) return null;
      let cols;
      if (trimmed.includes('\t')) cols = trimmed.split('\t');
      else if (/\s{2,}/.test(trimmed)) cols = trimmed.split(/\s{2,}/);
      else cols = trimmed.split(/[,，]/);
      cols = cols.map(c => c.trim());
      const text = cols[0];
      if (!text) return null;
      let zhuyin = cols[1] || '';
      let meaning = cols.slice(2).join(trimmed.includes('\t') || /\s{2,}/.test(trimmed) ? ' ' : ', ').trim();
      // 第二欄看起來不是注音(例如只填了詞語+意思)，就當成意思，注音自動產生
      if (zhuyin && !/[ㄅ-ㄩˊˇˋ˙]/.test(zhuyin)) { meaning = [zhuyin, meaning].filter(Boolean).join(', '); zhuyin = ''; }
      zhuyin = cleanFormat(zhuyin) || cleanFormat(textToZhuyin(text));
      return { text, zhuyin, meaning };
    }

    async function addBatchTasks() {
      const date = document.getElementById('adminDatePicker').value;
      const rows = document.getElementById('batchInput').value.split('\n').map(parseBatchLine).filter(Boolean);
      if (rows.length === 0) return alert('請先貼上題目！');
      let okCount = 0;
      const failed = [];
      for (let i = 0; i < rows.length; i++) {
        const ok = await adminWrite(`${FIREBASE_ROOT}/dailyTasks/${date}.json`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...rows[i], timestamp: Date.now() + i })
        }, `匯入「${rows[i].text}」`);
        if (ok) okCount++; else failed.push(rows[i].text);
      }
      if (failed.length === 0) document.getElementById('batchInput').value = "";
      alert(`✅ 成功匯入 ${okCount} 筆${failed.length ? `\n❌ 失敗：${failed.join('、')}` : ''}\n\n自動產生的注音是大陸讀音(例如 蘋 會是 ㄆㄧㄣˊ)，輕聲也常標不到，請在列表確認一下。`);
      loadAdminTasks();
    }

    async function deleteTask(taskId) {
      if (!confirm("確定刪除？")) return;
      const date = document.getElementById('adminDatePicker').value;
      await adminWrite(`${FIREBASE_ROOT}/dailyTasks/${date}/${taskId}.json`, { method: 'DELETE' }, '刪除題目'); loadAdminTasks();
    }

    function switchAddTab(type) {
      document.querySelectorAll('.tab-btn').forEach((b,i) => b.classList.toggle('active', (i===0&&type==='single')||(i===1&&type==='batch')));
      document.getElementById('tabSingle').classList.toggle('active', type==='single');
      document.getElementById('tabBatch').classList.toggle('active', type==='batch');
    }

    function autoFillZhuyin() {
      const text = document.getElementById('newTaskInput').value.trim();
      const zyInput = document.getElementById('newTaskZhuyin');
      if (zyInput.dataset.manual === '1') return; // 老師自己打過注音就不覆蓋
      zyInput.value = text ? cleanFormat(textToZhuyin(text)) : '';
    }

    /* ================= 🔁 間隔複習 (Spaced Repetition) =================
       資料存在 studentCompletions/{學生}/srs/{詞語}：
         { text, zhuyin, meaning, box, due, lastReviewed, correct, wrong }
       同一個詞語不管出現在哪一天，都算同一個字(用詞語文字當 key)。
       每個字有一個「盒子」0~5，盒子越高代表越熟，下次複習隔越久：
         答錯 → 回到盒子 0，明天再複習
         答對(當天第一次作答就對) → 往上一格，間隔 1→3→7→14→30→60 天
       一個字一天只有「當天第一次作答」會影響排程，避免重試把它算成熟了。 */
    const SRS_INTERVALS = [1, 3, 7, 14, 30, 60];
    const SRS_MAX_PER_DAY = 20;
    let srsData = {};
    let srsLoadedFor = null;
    let srsLoadCallId = 0;
    let reviewQueue = [];
    let reviewIndex = 0;
    let reviewWrongCount = 0;
    let reviewDoneToday = 0;
    let reviewBusy = false; // 答對後等待跳下一題的那 1 秒內，不接受作答(不然會算到下一個字頭上)

    function todayStr() { return formatDateStr(new Date()); }
    function addDays(dateStr, n) { const d = parseDateStr(dateStr); d.setDate(d.getDate() + n); return formatDateStr(d); }
    function srsKey(text) { return cleanFormat(text).replace(/[.#$\[\]\/]/g, '_'); }
    function srsUrl(student, key) {
      return `${FIREBASE_ROOT}/studentCompletions/${encodeURIComponent(student)}/srs${key ? '/' + encodeURIComponent(key) : ''}.json`;
    }

    async function loadSrsData() {
      const student = currentStudent;
      const myCallId = ++srsLoadCallId;
      try {
        const res = await fetchWithAuthRetry(srsUrl(student));
        const data = res.ok ? (await res.json()) || {} : {};
        if (myCallId !== srsLoadCallId) return;
        srsData = data; srsLoadedFor = student;
      } catch (e) {
        console.error('讀取複習資料失敗:', e);
        if (myCallId !== srsLoadCallId) return;
        srsData = {}; srsLoadedFor = null;
      }
      updateReviewBadge();
      if (currentPracticeMode === 4) startReviewSession();
    }

    function getDueWords() {
      const today = todayStr();
      return Object.entries(srsData)
        .filter(([, w]) => w && w.text && w.zhuyin && w.due <= today && w.lastReviewed !== today)
        .sort((a, b) => a[1].due.localeCompare(b[1].due) || (a[1].box || 0) - (b[1].box || 0))
        .slice(0, SRS_MAX_PER_DAY)
        .map(([key, w]) => ({ key, ...w }));
    }

    function updateReviewBadge() {
      const badge = document.getElementById('badgeReview');
      if (!badge) return;
      const n = getDueWords().length;
      badge.textContent = n;
      badge.style.display = n > 0 ? 'inline-block' : 'none';
    }

    // 練習(Part 1 或複習)時每次作答都會呼叫；只有當天第一次作答會改排程
    async function srsRecordAttempt(task, isCorrect) {
      if (!task || !task.text || srsLoadedFor !== currentStudent) return;
      const key = srsKey(task.text);
      const today = todayStr();
      const prev = srsData[key];
      if (prev && prev.lastReviewed === today) {
        // 今天已經排過了：只累計次數
        prev[isCorrect ? 'correct' : 'wrong'] = (prev[isCorrect ? 'correct' : 'wrong'] || 0) + 1;
      } else {
        const oldBox = prev ? (prev.box || 0) : -1;
        const box = isCorrect ? Math.min(oldBox + 1, SRS_INTERVALS.length - 1) : 0;
        srsData[key] = {
          text: task.text,
          zhuyin: task.zhuyin || (prev && prev.zhuyin) || '',
          meaning: task.meaning || (prev && prev.meaning) || '',
          box,
          due: addDays(today, SRS_INTERVALS[box]),
          lastReviewed: today,
          correct: ((prev && prev.correct) || 0) + (isCorrect ? 1 : 0),
          wrong: ((prev && prev.wrong) || 0) + (isCorrect ? 0 : 1)
        };
      }
      updateReviewBadge();
      try {
        const resp = await fetchWithAuthRetry(srsUrl(currentStudent, key), {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(srsData[key])
        });
        if (!resp.ok) console.error('複習排程寫入失敗:', resp.status, await resp.text().catch(() => ''));
      } catch (e) { console.error('複習排程寫入發生例外:', e); }
    }

    function startReviewSession() {
      reviewQueue = getDueWords();
      reviewIndex = 0;
      reviewDoneToday = 0;
      showReviewWord();
    }

    function nextDueInfo() {
      const upcoming = Object.values(srsData).filter(w => w && w.due).map(w => w.due).sort();
      const today = todayStr();
      const next = upcoming.find(d => d > today);
      return next ? `Next review: ${next.slice(5).replace('-', '/')}` : '';
    }

    function showReviewWord() {
      const info = document.getElementById('reviewInfo');
      const wordEl = document.getElementById('reviewWord');
      const meaningEl = document.getElementById('reviewMeaning');
      const msgEl = document.getElementById('reviewMessage');
      meaningEl.classList.remove('active');
      msgEl.textContent = ''; msgEl.className = 'message';
      reviewWrongCount = 0;
      reviewBusy = false;
      virtualInputText = ""; virtualCursorPos = 0; renderCustomInput();
      const answerArea = document.getElementById('sharedAnswerArea');
      const keyboard = document.getElementById('virtualKeyboard');
      const hasWord = srsLoadedFor === currentStudent && reviewIndex < reviewQueue.length;
      document.getElementById('reviewPrompt').style.display = hasWord ? '' : 'none';
      document.getElementById('reviewTtsBtn').style.display = hasWord ? '' : 'none';

      if (srsLoadedFor !== currentStudent) {
        info.textContent = 'Loading...'; wordEl.textContent = '—';
        answerArea.style.display = 'none'; keyboard.style.display = 'none';
        return;
      }
      if (reviewIndex >= reviewQueue.length) {
        const total = Object.keys(srsData).length;
        wordEl.textContent = reviewDoneToday > 0 ? '🎉 Review done for today!' : '🎉 Nothing to review today';
        info.textContent = total === 0
          ? 'Words you practice in Part 1 will show up here for review later.'
          : `Words in your review list: ${total}. ${nextDueInfo()}`;
        answerArea.style.display = 'none'; keyboard.style.display = 'none';
        if (reviewDoneToday > 0) {
          markStudyDay();
          fetchWithAuthRetry(`${FIREBASE_ROOT}/studentCompletions/${encodeURIComponent(currentStudent)}/${todayStr()}/rv.json`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: 'true'
          }).then(() => renderWeekCalendar()).catch(e => console.error('記錄複習完成失敗:', e));
          document.getElementById('modalTitle').textContent = `🎉 Review done, ${currentStudent}!`;
          document.getElementById('completionSummary').textContent = `You reviewed ${reviewDoneToday} word${reviewDoneToday > 1 ? 's' : ''} today!`;
          setTimeout(() => document.getElementById('completionModal').classList.add('active'), 400);
          reviewDoneToday = 0;
        }
        updateReviewBadge();
        return;
      }
      answerArea.style.display = ''; keyboard.style.display = '';
      const w = reviewQueue[reviewIndex];
      wordEl.textContent = w.text;
      info.textContent = `Word ${reviewIndex + 1} of ${reviewQueue.length}`;
    }

    function playReviewTTS() {
      const w = reviewQueue[reviewIndex];
      if (w) speakTTS(w.text);
    }

    function checkReviewAnswer() {
      const w = reviewQueue[reviewIndex];
      const msgEl = document.getElementById('reviewMessage');
      if (!w || reviewBusy) return;
      if (!virtualInputText) { msgEl.textContent = "⚠️ Please enter Zhuyin first!"; return; }
      const isCorrect = normalizeAnswer(virtualInputText) === normalizeAnswer(w.zhuyin);
      srsRecordAttempt(w, isCorrect);
      if (isCorrect) {
        playSfx('correct');
        msgEl.className = 'message success'; msgEl.textContent = '🎉 Correct!';
        if (w.meaning) {
          const meaningEl = document.getElementById('reviewMeaning');
          meaningEl.innerHTML = `📖 <b>Meaning:</b> ${escapeHtml(w.meaning)}`;
          meaningEl.classList.add('active');
        }
        reviewDoneToday++;
        reviewBusy = true;
        reviewIndex++;
        setTimeout(() => { if (currentPracticeMode === 4) showReviewWord(); }, 1100);
      } else {
        playSfx('wrong');
        reviewWrongCount++;
        msgEl.className = 'message error';
        msgEl.innerHTML = reviewWrongCount === 1
          ? '❌ Not quite, try again!'
          : `❌ Incorrect!<br><button class="btn-show-answer" onclick="revealReviewAnswer()">💡 Show Answer</button>`;
      }
    }

    function revealReviewAnswer() {
      const w = reviewQueue[reviewIndex];
      if (w) document.getElementById('reviewMessage').innerHTML = `💡 Answer: <b>${escapeHtml(w.zhuyin)}</b> (type it correctly once to continue)`;
    }

    function submitAnswer() {
      if (currentPracticeMode === 4) checkReviewAnswer();
      else checkAnswer();
    }

    window.onload = init;
