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
        placeholder.textContent = ' 點選下方鍵盤輸入...';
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
      virtualCursorPos = 0;
      renderCustomInput();
    }

    function virtualKeyPress(sym) {
      playZhuyinAudio(sym);
      virtualInputText = virtualInputText.substring(0, virtualCursorPos) + sym + virtualInputText.substring(virtualCursorPos);
      virtualCursorPos += sym.length;
      renderCustomInput();
      saveLocalProgress();
    }

    function virtualKeyBackspace() {
      if (virtualCursorPos > 0) {
        virtualInputText = virtualInputText.substring(0, virtualCursorPos - 1) + virtualInputText.substring(virtualCursorPos);
        virtualCursorPos--;
        renderCustomInput();
        saveLocalProgress();
      }
    }

    function getLocalStorageKey() {
      const date = formatDateStr(selectedDateObj);
      return `zuyin_practice_${currentStudent}_${date}`;
    }

    function saveLocalProgress() {
      if (!currentTaskId) return;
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
      await authReady;
      autoDetectDevice();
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

    async function renderWeekCalendar() {
      const grid = document.getElementById('weekDaysGrid');
      grid.innerHTML = '';
      const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      document.getElementById('weekTitle').textContent = `${currentWeekStartDate.getFullYear()}/${String(currentWeekStartDate.getMonth() + 1).padStart(2,'0')}`;

      for (let i = 0; i < 7; i++) {
        const d = new Date(currentWeekStartDate);
        d.setDate(d.getDate() + i);
        const dateStr = formatDateStr(d);

        const card = document.createElement('div');
        const isSelected = dateStr === formatDateStr(selectedDateObj);
        card.className = `day-card ${isSelected ? 'active' : ''}`;
        card.onclick = () => selectCalendarDate(dateStr);

        let statusText = '';
        let statusClass = '';

        try {
          const compRes = await fetchWithAuthRetry(`${FIREBASE_ROOT}/studentCompletions/${currentStudent}/${dateStr}.json`);
          const compData = await compRes.json();
          if (compData) {
            if (compData.p1 && compData.p2 && compData.p3) { statusText = '🏆 All Clear'; statusClass = 'status-badge-complete'; }
            else if (compData.p1 || compData.p2 || compData.p3) { statusText = '✅ Done'; statusClass = 'status-badge-part'; }
          }
        } catch(e){}

        card.innerHTML = `
          <div class="day-name">${dayNames[i]}</div>
          <div class="day-date">${d.getDate()}</div>
          <div class="day-status ${statusClass}">${statusText}</div>
        `;
        grid.appendChild(card);
      }
    }

    function selectCalendarDate(dateStr) {
      selectedDateObj = new Date(dateStr);
      document.getElementById('studentDatePicker').value = dateStr;
      loadStudentTasks();
    }

    function syncDateFromPicker() {
      const val = document.getElementById('studentDatePicker').value;
      if (val) {
        selectedDateObj = new Date(val);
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
      select.value = currentStudent;
      document.getElementById('targetPrompt').textContent = `👦 ${currentStudent}, enter Zhuyin for:`;
    }

    async function addNewStudent() {
      const name = prompt("Enter new student's name:");
      if (!name || !name.trim()) return;
      const cleanName = name.trim();
      if (!studentsList.includes(cleanName)) {
        studentsList.push(cleanName);
        await fetchWithAuthRetry(`${FIREBASE_ROOT}/students.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(studentsList) });
        currentStudent = cleanName; renderStudentDropdowns(); loadStudentTasks();
      }
    }

    function changeCurrentStudent() {
      currentStudent = document.getElementById('studentSelect').value;
      document.getElementById('targetPrompt').textContent = `👦 ${currentStudent}, enter Zhuyin for:`;
      loadStudentTasks();
    }

    function handleAdminAccess() {
      if (isAdmin) {
        isAdmin = false;
        document.getElementById('adminView').classList.remove('active');
        document.getElementById('studentView').classList.add('active');
        document.getElementById('userSelectBar').style.display = 'flex';
        document.getElementById('toggleAdminBtn').textContent = "👑 後台";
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

      document.getElementById('practiceMode0').style.display = mode === 0 ? 'block' : 'none';
      document.getElementById('practiceMode1').style.display = mode === 1 ? 'block' : 'none';
      document.getElementById('practiceMode2').style.display = mode === 2 ? 'block' : 'none';
      document.getElementById('practiceMode3').style.display = mode === 3 ? 'block' : 'none';

      if (mode === 0) updateFlashcardUI();
      if (mode === 2) initMatchGame();
      if (mode === 3) updatePart3UI();
    }

    function updateFlashcardUI() {
      if (taskKeysArr.length === 0) {
        document.getElementById('fcWord').textContent = "🎉 今天沒有安排任務";
        document.getElementById('fcZhuyin').textContent = "";
        document.getElementById('fcMeaning').textContent = "先休息一下，明天再來練習吧！";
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
      if (!confirm('確定要清除目前的配對進度，重新開始嗎？')) return;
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

      const shuffledWords = [...validTasks].sort(() => Math.random() - 0.5);
      const shuffledMeanings = [...validTasks].sort(() => Math.random() - 0.5);

      shuffledWords.forEach(item => {
        const card = document.createElement('div');
        card.className = `match-card ${matchMatchedIds.has(item.id) ? 'matched' : ''}`;
        card.dataset.id = item.id;
        card.innerHTML = `<div>${item.text}</div><div style="font-size:12px; color:#64748b;">(${item.zhuyin||''})</div>`;
        card.onclick = () => selectWordCard(card);
        wordsCol.appendChild(card);
      });

      shuffledMeanings.forEach(item => {
        const card = document.createElement('div');
        card.className = `match-card ${matchMatchedIds.has(item.id) ? 'matched' : ''}`;
        card.dataset.id = item.id;
        card.innerHTML = `<div>📖 ${item.meaning}</div>`;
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
        document.getElementById('displayWordPart3').textContent = "🎉 今天沒有任務";
        document.getElementById('displayZhuyinPart3').textContent = '';
        return;
      }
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

    async function toggleRecording() {
      if (!isRecording) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          mediaRecorder = new MediaRecorder(stream);
          audioChunks = [];

          mediaRecorder.ondataavailable = e => { if (e.data.size > 0) audioChunks.push(e.data); };
          mediaRecorder.onstop = async () => {
            const audioBlob = new Blob(audioChunks, { type: 'audio/webm' });
            const reader = new FileReader();
            reader.readAsDataURL(audioBlob);
            reader.onloadend = async () => {
              const base64Audio = reader.result;
              await uploadAudioToFirebase(currentTaskId, base64Audio);
              updatePart3UI();
              await checkPart3Completion();
              if (!isPart3Completed) {
                setTimeout(autoNextPart3Task, 900);
              }
            };
          };

          mediaRecorder.start();
          isRecording = true;
          document.getElementById('recBtn').classList.add('recording');
          document.getElementById('recIcon').textContent = "⏹️";
          document.getElementById('recText').textContent = "Stop Recording";
          document.getElementById('recStatus').textContent = "🔴 Recording... Click to finish.";
        } catch(e) {
          alert("無法存取麥克風，請確保已為瀏覽器開啓麥克風權限！");
        }
      } else {
        mediaRecorder.stop();
        mediaRecorder.stream.getTracks().forEach(track => track.stop());
        isRecording = false;
        document.getElementById('recBtn').classList.remove('recording');
        document.getElementById('recIcon').textContent = "🎙️";
        document.getElementById('recText').textContent = "Re-record";
        document.getElementById('recStatus').textContent = "✅ Recording saved successfully!";
      }
    }

    async function uploadAudioToFirebase(taskId, base64Audio) {
      const selectedDate = formatDateStr(selectedDateObj);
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
        }
      } catch(e) {
        console.error("Audio sync failed, saved locally", e);
      }
    }

    async function loadAudioFromFirebase() {
      const selectedDate = formatDateStr(selectedDateObj);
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

    async function saveCompletionToFirebase(partKey, isDone) {
      const selectedDate = formatDateStr(selectedDateObj);
      try {
        const resp = await fetchWithAuthRetry(`${FIREBASE_ROOT}/studentCompletions/${currentStudent}/${selectedDate}/${partKey}.json`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(isDone)
        });
        if (!resp.ok) {
          const errBody = await resp.text().catch(() => '');
          console.error('saveCompletionToFirebase 寫入失敗:', resp.status, errBody);
        }
      } catch(e){ console.error('saveCompletionToFirebase 發生例外:', e); }
    }

    async function recordFirebaseStat(date, taskId, partKey, field) {
      try {
        const statRes = await fetch(`${FIREBASE_ROOT}/dailyTasks/${date}/${taskId}/studentStats/${currentStudent}/${partKey}_${field}.json`);
        const currentCount = (await statRes.json()) || 0;
        const resp = await fetchWithAuthRetry(`${FIREBASE_ROOT}/dailyTasks/${date}/${taskId}/studentStats/${currentStudent}/${partKey}_${field}.json`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(currentCount + 1)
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

      document.getElementById('fcWord').textContent = "載入中...";
      document.getElementById('fcZhuyin').textContent = "";
      document.getElementById('fcMeaning').textContent = "";
      document.getElementById('displayWord').textContent = "載入中...";
      document.getElementById('displayWordPart3').textContent = "載入中...";
      if (selectorPart1) selectorPart1.innerHTML = "<span style='color:#64748b; font-size:13px;'>載入中...</span>";
      if (selectorPart3) selectorPart3.innerHTML = "<span style='color:#64748b; font-size:13px;'>載入中...</span>";

      const myLoadCallId = ++loadStudentTasksCallId;
      try {
        const res = await fetch(`${FIREBASE_ROOT}/dailyTasks/${selectedDate}.json`);
        const data = await res.json() || {};
        if (myLoadCallId !== loadStudentTasksCallId) return; // 有更新的讀取請求已經開始，這次讀取的結果已經過期，放棄套用
        currentTasks = data; taskKeysArr = Object.keys(data);
        taskStatusMap = {}; taskWrongCountMap = {}; matchMatchedIds.clear(); recordedAudioMap = {};

        try {
          const compRes = await fetchWithAuthRetry(`${FIREBASE_ROOT}/studentCompletions/${currentStudent}/${selectedDate}.json`);
          const compData = await compRes.json() || {};
          isPart1Completed = !!compData.p1;
          isPart2Completed = !!compData.p2;
          isPart3Completed = !!compData.p3;
        } catch(e){ isPart1Completed = false; isPart2Completed = false; isPart3Completed = false; }

        await loadAudioFromFirebase();
        const savedProgress = loadLocalProgress();

        document.getElementById('badgePart1').style.display = isPart1Completed ? 'inline-block' : 'none';
        document.getElementById('badgePart2').style.display = isPart2Completed ? 'inline-block' : 'none';
        document.getElementById('badgePart3').style.display = isPart3Completed ? 'inline-block' : 'none';

        if (myLoadCallId !== loadStudentTasksCallId) return; // 期間又有更新的讀取請求開始了，這次結果已經過期

        renderWeekCalendar();

        if (selectorPart1) selectorPart1.innerHTML = "";
        if (selectorPart3) selectorPart3.innerHTML = "";

        if (taskKeysArr.length === 0) {
          if (selectorPart1) selectorPart1.innerHTML = "<span style='color:#64748b; font-size:13px;'>🎉 今天沒有安排任務</span>";
          if (selectorPart3) selectorPart3.innerHTML = "<span style='color:#64748b; font-size:13px;'>🎉 今天沒有安排任務</span>";
          document.getElementById('displayWord').textContent = "🎉 今天沒有任務";
          document.getElementById('displayWordPart3').textContent = "🎉 今天沒有任務";
          currentTaskId = null; 
          virtualInputText = ""; virtualCursorPos = 0;
          renderCustomInput();
          updateFlashcardUI();
          if (currentPracticeMode === 2) initMatchGame();
          if (currentPracticeMode === 3) updatePart3UI();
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

      } catch(e){
        console.error('loadStudentTasks failed:', e);
        document.getElementById('fcWord').textContent = "⚠️ 載入失敗";
        document.getElementById('fcZhuyin').textContent = "";
        document.getElementById('fcMeaning').textContent = "請檢查網路連線後重新整理頁面";
        document.getElementById('displayWord').textContent = "⚠️ 載入失敗";
        document.getElementById('displayWordPart3').textContent = "⚠️ 載入失敗";
        if (selectorPart1) selectorPart1.innerHTML = "<span style='color:#dc2626; font-size:13px;'>⚠️ 載入失敗，請重新整理頁面</span>";
        if (selectorPart3) selectorPart3.innerHTML = "<span style='color:#dc2626; font-size:13px;'>⚠️ 載入失敗，請重新整理頁面</span>";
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
      chip.innerHTML = `<span>${idx + 1}. ${taskData.text}</span> ${statusHtml}`;
      chip.onclick = () => selectTask(id);
    }

    function selectTask(id) {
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
        meaningEl.innerHTML = `📖 <b>Meaning:</b> ${currentTasks[id].meaning}`;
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
      const isCorrect = (cleanFormat(virtualInputText) === cleanFormat(correctZhuyinAnswer));

      if (isCorrect) {
        playSfx('correct'); msgEl.className = "message success"; msgEl.innerHTML = "🎉 Excellent! Correct!";
        taskStatusMap[currentTaskId] = 'correct'; recordFirebaseStat(selectedDate, currentTaskId, 'part1', 'correct');
        saveLocalProgress();

        if (currentTasks[currentTaskId].meaning) {
          const meaningEl = document.getElementById('meaningDisplay');
          meaningEl.innerHTML = `📖 <b>Meaning:</b> ${currentTasks[currentTaskId].meaning}`;
          meaningEl.classList.add('active');
        }

        renderTaskChip('taskSelectorPart1', currentTaskId, taskKeysArr.indexOf(currentTaskId), currentTasks[currentTaskId]);

        if (taskKeysArr.every(id => taskStatusMap[id] === 'correct')) {
          isPart1Completed = true;
          await saveCompletionToFirebase('p1', true);
          document.getElementById('badgePart1').style.display = 'inline-block';
          renderWeekCalendar();
          document.getElementById('modalTitle').textContent = `🎉 Awesome, ${currentStudent}!`;
          document.getElementById('completionSummary').textContent = `You completed all Zhuyin tasks!`;
          speakTTS(`Awesome ${currentStudent}! You got all the answers right!`);
          setTimeout(() => document.getElementById('completionModal').classList.add('active'), 600);
        } else {
          setTimeout(autoNextTask, 1000);
        }
      } else {
        playSfx('wrong'); msgEl.className = "message error"; taskStatusMap[currentTaskId] = 'wrong';
        recordFirebaseStat(selectedDate, currentTaskId, 'part1', 'wrong');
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

    function revealAnswer() { document.getElementById('resultMessage').innerHTML = `💡 Answer: <b>${correctZhuyinAnswer}</b>`; }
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
                <b>${index + 1}. ${item.text}</b> <span style="font-size:12px; color:#64748b;">(${item.zhuyin || '未設定'})</span>
                <br><span style="font-size:12px; color:#475569;">📖 ${item.meaning || '無解釋'}</span>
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
      } catch(e){}
    }

    function toggleSelectAll(masterCb) { document.querySelectorAll('.task-checkbox').forEach(cb => cb.checked = masterCb.checked); }

    async function deleteSelectedTasks() {
      const cbs = document.querySelectorAll('.task-checkbox:checked');
      if (cbs.length === 0) return alert("請勾選要刪除的題目！");
      if (!confirm(`確定要刪除選取的 ${cbs.length} 筆題目嗎？`)) return;

      const date = document.getElementById('adminDatePicker').value;
      const promises = Array.from(cbs).map(cb => fetchWithAuthRetry(`${FIREBASE_ROOT}/dailyTasks/${date}/${cb.dataset.id}.json`, { method: 'DELETE' }));
      await Promise.all(promises); loadAdminTasks();
    }

    function openTaskEdit(taskId) {
      editingTaskId = taskId; const task = currentTasks[taskId]; if (!task) return;
      document.getElementById('editTaskText').value = task.text || "";
      document.getElementById('editTaskZhuyin').value = task.zhuyin || "";
      document.getElementById('editTaskMeaning').value = task.meaning || "";
      document.getElementById('editModal').classList.add('active');
    }

    async function saveTaskEdit() {
      if (!editingTaskId) return;
      const date = document.getElementById('adminDatePicker').value;
      await fetchWithAuthRetry(`${FIREBASE_ROOT}/dailyTasks/${date}/${editingTaskId}.json`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: document.getElementById('editTaskText').value.trim(),
          zhuyin: cleanFormat(document.getElementById('editTaskZhuyin').value.trim()),
          meaning: document.getElementById('editTaskMeaning').value.trim()
        })
      });
      closeModal('editModal'); loadAdminTasks();
    }

    async function addTask() {
      const date = document.getElementById('adminDatePicker').value;
      const text = document.getElementById('newTaskInput').value.trim();
      const zhuyin = cleanFormat(document.getElementById('newTaskZhuyin').value.trim());
      const meaning = document.getElementById('newTaskMeaning').value.trim();
      if (!text || !zhuyin) return alert("請填寫詞語與注音！");

      await fetchWithAuthRetry(`${FIREBASE_ROOT}/dailyTasks/${date}.json`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, zhuyin, meaning, timestamp: Date.now() })
      });
      document.getElementById('newTaskInput').value = ""; document.getElementById('newTaskZhuyin').value = ""; document.getElementById('newTaskMeaning').value = "";
      loadAdminTasks();
    }

    async function addBatchTasks() {
      const date = document.getElementById('adminDatePicker').value;
      const lines = document.getElementById('batchInput').value.trim().split('\n');
      for (let line of lines) {
        const cols = line.trim().split(/\t|,/); if (!cols[0]) continue;
        let zhuyin = cols[1] ? cleanFormat(cols[1].trim()) : '';
        if (!zhuyin && window.pinyinpro) zhuyin = cleanFormat(window.pinyinpro.pinyin(cols[0].trim(), { type: 'zhuyin' }));
        await fetchWithAuthRetry(`${FIREBASE_ROOT}/dailyTasks/${date}.json`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: cols[0].trim(), zhuyin, meaning: cols[2] ? cols[2].trim() : "", timestamp: Date.now() })
        });
      }
      document.getElementById('batchInput').value = ""; loadAdminTasks();
    }

    async function deleteTask(taskId) {
      if (!confirm("確定刪除？")) return;
      const date = document.getElementById('adminDatePicker').value;
      await fetchWithAuthRetry(`${FIREBASE_ROOT}/dailyTasks/${date}/${taskId}.json`, { method: 'DELETE' }); loadAdminTasks();
    }

    function switchAddTab(type) {
      document.querySelectorAll('.tab-btn').forEach((b,i) => b.classList.toggle('active', (i===0&&type==='single')||(i===1&&type==='batch')));
      document.getElementById('tabSingle').classList.toggle('active', type==='single');
      document.getElementById('tabBatch').classList.toggle('active', type==='batch');
    }

    function autoFillZhuyin() {
      const text = document.getElementById('newTaskInput').value.trim();
      if (text && window.pinyinpro) document.getElementById('newTaskZhuyin').value = cleanFormat(window.pinyinpro.pinyin(text, { type: 'zhuyin' }));
    }

    window.onload = init;
