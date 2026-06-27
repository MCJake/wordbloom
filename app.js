/* ===== WordBloom - App Logic ===== */

// ===== IndexedDB =====
const DB_NAME = 'WordBloomDB';
const DB_VERSION = 1;
let db;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('words')) {
        db.createObjectStore('words', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('dailyLog')) {
        db.createObjectStore('dailyLog', { keyPath: 'date' });
      }
      if (!db.objectStoreNames.contains('sentences')) {
        db.createObjectStore('sentences', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('settings')) {
        const store = db.createObjectStore('settings', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('achievements')) {
        db.createObjectStore('achievements', { keyPath: 'id' });
      }
    };
    req.onsuccess = (e) => { db = e.target.result; resolve(db); };
    req.onerror = (e) => reject(e.target.error);
  });
}

function dbPut(storeName, data) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(data);
    tx.oncomplete = () => resolve();
    tx.onerror = (e) => reject(e.target.error);
  });
}

function dbGet(storeName, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = (e) => reject(e.target.error);
  });
}

function dbGetAll(storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = (e) => reject(e.target.error);
  });
}

function dbDelete(storeName, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = (e) => reject(e.target.error);
  });
}

// ===== Settings =====
async function getSetting(key, defaultValue) {
  const result = await dbGet('settings', key);
  return result ? result.value : defaultValue;
}

async function setSetting(key, value) {
  await dbPut('settings', { key, value });
}

// ===== Daily Limit Calculation =====
function getDailyLimit(dayCount) {
  // Day 1-7: N=1, Day 8-21: N=2, Day 22-42: N=3, etc.
  let cumulative = 0;
  for (let n = 1; n <= 10; n++) {
    cumulative = 7 * n * (n - 1) / 2;
    if (dayCount <= cumulative) {
      return Math.max(1, n - 1);
    }
  }
  return 10;
}

function getNextLevelInfo(dayCount) {
  const currentLimit = getDailyLimit(dayCount);
  if (currentLimit >= 10) return null;
  const nextLevel = currentLimit + 1;
  const daysNeeded = 7 * nextLevel * (nextLevel - 1) / 2;
  const daysRemaining = daysNeeded - dayCount;
  return { nextLevel, daysRemaining };
}

// ===== User Progress =====
async function getUserStartDate() {
  let date = await getSetting('startDate', null);
  if (!date) {
    date = todayStr();
    await setSetting('startDate', date);
  }
  return date;
}

function todayStr() {
  return new Date().toISOString().split('T')[0];
}

function daysBetween(d1, d2) {
  return Math.floor((new Date(d2) - new Date(d1)) / (1000 * 60 * 60 * 24)) + 1;
}

async function getUserDayCount() {
  const startDate = await getUserStartDate();
  return daysBetween(startDate, todayStr());
}

async function getTodayAddedCount() {
  const today = todayStr();
  const log = await dbGet('dailyLog', today);
  return log ? log.wordIds.length : 0;
}

async function getTodayRemainingSlots() {
  const dayCount = await getUserDayCount();
  const limit = getDailyLimit(dayCount);
  const added = await getTodayAddedCount();
  return Math.max(0, limit - added);
}

// ===== Word Validation =====
async function validateWord(word) {
  const clean = word.trim().toLowerCase();
  if (!clean || clean.length < 2) return { valid: false, error: '请输入至少2个字母' };
  if (!/^[a-zA-Z]+$/.test(clean)) return { valid: false, error: '仅支持英文字母' };

  // Check if already added
  const allWords = await dbGetAll('words');
  if (allWords.some(w => w.word === clean)) {
    return { valid: false, error: '该单词已在资产中' };
  }

  try {
    const resp = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${clean}`);
    if (!resp.ok) {
      return { valid: false, error: '搁着发明单词呢？' };
    }
    const data = await resp.json();
    if (!data || data.length === 0 || !data[0].meanings) {
      return { valid: false, error: '搁着发明单词呢？' };
    }
    return { valid: true, data: data[0] };
  } catch {
    return { valid: false, error: '网络错误，请稍后重试' };
  }
}

// ===== Word Management =====
async function addWord(word, apiData) {
  const wordObj = {
    id: Date.now().toString(),
    word: word.trim().toLowerCase(),
    phonetic: apiData.phonetic || (apiData.phonetics && apiData.phonetics[0] && apiData.phonetics[0].text) || '',
    definitions: [],
    dateAdded: todayStr()
  };

  if (apiData.meanings) {
    for (const m of apiData.meanings) {
      for (const d of m.definitions) {
        wordObj.definitions.push({
          partOfSpeech: m.partOfSpeech,
          definition: d.definition,
          example: d.example || ''
        });
      }
    }
  }

  await dbPut('words', wordObj);

  // Update daily log
  const today = todayStr();
  let log = await dbGet('dailyLog', today);
  if (!log) {
    log = { date: today, wordIds: [] };
  }
  log.wordIds.push(wordObj.id);
  await dbPut('dailyLog', log);

  return wordObj;
}

// ===== Sentence Generation =====
const sentenceTemplates = {
  1: [
    'The word "{w1}" is commonly used in everyday English.',
    'I learned a new word today: "{w1}".',
    'Can you use "{w1}" in a sentence?',
    '"{w1}" is an interesting word to know.',
    'She paused, searching for the right word: "{w1}".',
    'The teacher wrote "{w1}" on the blackboard.',
    'He looked up "{w1}" in the dictionary.',
    'Understanding "{w1}" is key to this passage.',
  ],
  2: [
    'The {w1} was remarkably {w2} today.',
    'I {w1} the {w2} with great care.',
    'She couldn\'t {w1} because of the {w2}.',
    'The {w1} and the {w2} were both impressive.',
    'He wanted to {w1} the {w2} before sunset.',
    'A {w1} can sometimes be {w2}.',
    'They {w1} the {w2} without hesitation.',
    'The {w1} seemed more {w2} than expected.',
  ],
  3: [
    'The {w1} was {w2} and {w3} at the same time.',
    'I {w1} the {w2} when I saw the {w3}.',
    'She felt {w1} about the {w2} and the {w3}.',
    'The {w1}, {w2}, and {w3} are all connected.',
    'To {w1} a {w2}, you need to be {w3}.',
    'The {w1} became {w2} after the {w3}.',
    '{w1} is essential for {w2} and {w3}.',
    'They {w1} the {w2} with a sense of {w3}.',
  ]
};

function generateSentence(words) {
  const count = words.length;
  const templates = sentenceTemplates[count] || sentenceTemplates[3];
  const template = templates[Math.floor(Math.random() * templates.length)];

  let sentence = template;
  for (let i = 0; i < count; i++) {
    sentence = sentence.replace(`{w${i + 1}}`, `<strong>${words[i].word}</strong>`);
  }

  return sentence;
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function generateSentenceCards(count = 5) {
  const allWords = await dbGetAll('words');
  if (allWords.length === 0) return [];

  const cards = [];
  for (let i = 0; i < count; i++) {
    // 2.1: Random 1-3 words, not always 3
    const wordCount = Math.min(allWords.length, Math.floor(Math.random() * 3) + 1);
    const selected = shuffle(allWords).slice(0, wordCount);
    const sentenceHTML = generateSentence(selected);

    // Save sentence to DB for graph co-occurrence tracking
    const sentenceRecord = {
      wordIds: selected.map(w => w.id),
      date: todayStr()
    };
    await dbPut('sentences', sentenceRecord);

    cards.push({
      words: selected,
      sentenceHTML
    });
  }
  return cards;
}

// ===== Achievements =====
const ACHIEVEMENTS = [
  { id: 'first_word', name: '初识英语', desc: '记录第一个单词', icon: '🌱', condition: (s) => s.totalWords >= 1 },
  { id: 'streak_3', name: '三日坚持', desc: '连续记录3天', icon: '🔥', condition: (s) => s.streak >= 3 },
  { id: 'streak_7', name: '一周达人', desc: '连续记录7天', icon: '⭐', condition: (s) => s.streak >= 7 },
  { id: 'streak_14', name: '两周坚持', desc: '连续记录14天', icon: '🌟', condition: (s) => s.streak >= 14 },
  { id: 'streak_21', name: '习惯养成', desc: '连续记录21天', icon: '🏆', condition: (s) => s.streak >= 21 },
  { id: 'streak_30', name: '月度之星', desc: '连续记录30天', icon: '💎', condition: (s) => s.streak >= 30 },
  { id: 'streak_50', name: '五十日', desc: '连续记录50天', icon: '👑', condition: (s) => s.streak >= 50 },
  { id: 'streak_100', name: '百日筑基', desc: '连续记录100天', icon: '🐉', condition: (s) => s.streak >= 100 },
  { id: 'words_50', name: '词汇收集者', desc: '累计收录50个单词', icon: '📚', condition: (s) => s.totalWords >= 50 },
  { id: 'words_100', name: '词汇达人', desc: '累计收录100个单词', icon: '📖', condition: (s) => s.totalWords >= 100 },
  { id: 'words_200', name: '词汇大师', desc: '累计收录200个单词', icon: '🧠', condition: (s) => s.totalWords >= 200 },
  { id: 'level_5', name: '升级了', desc: '每日限额达到5个', icon: '🎯', condition: (s) => s.dailyLimit >= 5 },
  { id: 'level_10', name: '满级达成', desc: '每日限额达到10个', icon: '🚀', condition: (s) => s.dailyLimit >= 10 },
];

async function initAchievements() {
  for (const ach of ACHIEVEMENTS) {
    const existing = await dbGet('achievements', ach.id);
    if (!existing) {
      await dbPut('achievements', {
        id: ach.id,
        name: ach.name,
        desc: ach.desc,
        icon: ach.icon,
        unlocked: false,
        unlockedDate: null
      });
    }
  }
}

async function getAchievementState() {
  const totalWords = (await dbGetAll('words')).length;
  const dayCount = await getUserDayCount();
  const dailyLimit = getDailyLimit(dayCount);
  const streak = await calculateStreak();
  return { totalWords, dayCount, dailyLimit, streak };
}

async function calculateStreak() {
  const today = todayStr();
  const allLogs = await dbGetAll('dailyLog');
  const datesWithWords = new Set(allLogs.filter(l => l.wordIds.length > 0).map(l => l.date));

  let streak = 0;
  let checkDate = new Date(today);

  // Check if today has words, if not, check yesterday
  if (!datesWithWords.has(today)) {
    checkDate.setDate(checkDate.getDate() - 1);
  }

  while (true) {
    const dateStr = checkDate.toISOString().split('T')[0];
    if (datesWithWords.has(dateStr)) {
      streak++;
      checkDate.setDate(checkDate.getDate() - 1);
    } else {
      break;
    }
  }
  return streak;
}

async function checkAchievements() {
  const state = await getAchievementState();
  const allAchievements = await dbGetAll('achievements');
  const newlyUnlocked = [];

  for (const ach of ACHIEVEMENTS) {
    const stored = allAchievements.find(a => a.id === ach.id);
    if (stored && !stored.unlocked && ach.condition(state)) {
      stored.unlocked = true;
      stored.unlockedDate = todayStr();
      await dbPut('achievements', stored);
      newlyUnlocked.push(stored);
    }
  }

  return newlyUnlocked;
}

// ===== Graph Visualization =====
class WordGraph {
  constructor(canvas, words) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.words = words;
    this.nodes = [];
    this.edges = [];
    this.dragging = null;
    this.offsetX = 0;
    this.offsetY = 0;
    this.scale = 1;
    this.panStart = null;
    this.pinchStartDist = null;
    this.pinchStartScale = 1;
    this.animationId = null;
    this.init();
  }

  init() {
    this.resizeCanvas();
    this.createNodes();
    this.createEdges();
    this.bindEvents();
    this.animate();
  }

  resizeCanvas() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = rect.width * dpr;
    this.canvas.height = rect.height * dpr;
    this.canvas.style.width = rect.width + 'px';
    this.canvas.style.height = rect.height + 'px';
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.width = rect.width;
    this.height = rect.height;
  }

  createNodes() {
    const cx = this.width / 2;
    const cy = this.height / 2;
    // Spread nodes over a wider area for better network visualization
    const spread = Math.max(300, this.words.length * 40);
    this.nodes = this.words.map((w, i) => ({
      id: w.id,
      word: w.word,
      // Use a ring layout as base, then random perturbation
      x: cx + Math.cos((i / this.words.length) * Math.PI * 2) * spread * 0.5 + (Math.random() - 0.5) * spread,
      y: cy + Math.sin((i / this.words.length) * Math.PI * 2) * spread * 0.5 + (Math.random() - 0.5) * spread,
      vx: 0,
      vy: 0,
      // 1.2: radius reduced to half of original
      radius: Math.max(10, Math.min(18, w.word.length * 1.5 + 7))
    }));
  }

  createEdges() {
    this.edges = [];
    const addedPairs = new Set();

    // Helper: determine primary POS for a word
    const getPrimaryPOS = (word) => {
      if (!word.definitions || word.definitions.length === 0) return null;
      const pos = word.definitions[0].partOfSpeech.toLowerCase();
      if (pos === 'noun' || pos === 'n' || pos === 'n.' || pos.startsWith('n')) return 'noun';
      if (pos === 'verb' || pos === 'v' || pos === 'v.' || pos.startsWith('v')) return 'verb';
      if (pos === 'adjective' || pos === 'adj' || pos === 'adj.' || pos === 'a' || pos === 'a.' || pos.startsWith('adj')) return 'adjective';
      // Also check other definitions
      for (const d of word.definitions) {
        const p = d.partOfSpeech.toLowerCase();
        if (p === 'noun' || p === 'n' || p === 'n.' || p.startsWith('n')) return 'noun';
        if (p === 'verb' || p === 'v' || p === 'v.' || p.startsWith('v')) return 'verb';
        if (p === 'adjective' || p === 'adj' || p === 'adj.' || p === 'a' || p === 'a.' || p.startsWith('adj')) return 'adjective';
      }
      return null;
    };

    // Group nodes by POS
    const nouns = [];
    const verbs = [];
    const adjectives = [];

    for (const node of this.nodes) {
      const word = this.words.find(w => w.id === node.id);
      const pos = getPrimaryPOS(word);
      if (pos === 'noun') nouns.push(node);
      else if (pos === 'verb') verbs.push(node);
      else if (pos === 'adjective') adjectives.push(node);
    }

    // Solid lines: connect all nouns to each other
    for (let i = 0; i < nouns.length; i++) {
      for (let j = i + 1; j < nouns.length; j++) {
        const pairKey = [nouns[i].id, nouns[j].id].sort().join('-');
        if (!addedPairs.has(pairKey)) {
          addedPairs.add(pairKey);
          this.edges.push({ source: nouns[i], target: nouns[j], type: 'solid' });
        }
      }
    }

    // Dashed lines: connect all verbs to each other
    for (let i = 0; i < verbs.length; i++) {
      for (let j = i + 1; j < verbs.length; j++) {
        const pairKey = [verbs[i].id, verbs[j].id].sort().join('-');
        if (!addedPairs.has(pairKey)) {
          addedPairs.add(pairKey);
          this.edges.push({ source: verbs[i], target: verbs[j], type: 'dashed' });
        }
      }
    }

    // Dotted lines: connect all adjectives to each other
    for (let i = 0; i < adjectives.length; i++) {
      for (let j = i + 1; j < adjectives.length; j++) {
        const pairKey = [adjectives[i].id, adjectives[j].id].sort().join('-');
        if (!addedPairs.has(pairKey)) {
          addedPairs.add(pairKey);
          this.edges.push({ source: adjectives[i], target: adjectives[j], type: 'dotted' });
        }
      }
    }
  }

  bindEvents() {
    this.canvas.addEventListener('mousedown', (e) => this.onPointerDown(e));
    this.canvas.addEventListener('mousemove', (e) => this.onPointerMove(e));
    this.canvas.addEventListener('mouseup', (e) => this.onPointerUp(e));
    this.canvas.addEventListener('wheel', (e) => this.onWheel(e));

    this.canvas.addEventListener('touchstart', (e) => {
      if (e.touches.length === 1) {
        this.onPointerDown(e.touches[0]);
      } else if (e.touches.length === 2) {
        // 1.3: Pinch-to-zoom
        this.pinchStartDist = this.getPinchDist(e.touches);
        this.pinchStartScale = this.scale;
        this.dragging = null;
      }
    }, { passive: false });

    this.canvas.addEventListener('touchmove', (e) => {
      if (e.touches.length === 1) {
        this.onPointerMove(e.touches[0]);
      } else if (e.touches.length === 2) {
        // 1.3: Pinch-to-zoom
        e.preventDefault();
        const dist = this.getPinchDist(e.touches);
        if (this.pinchStartDist) {
          this.scale = Math.max(0.3, Math.min(4, this.pinchStartScale * (dist / this.pinchStartDist)));
        }
      }
    }, { passive: false });

    this.canvas.addEventListener('touchend', (e) => {
      if (e.touches.length === 0) {
        this.onPointerUp();
        this.pinchStartDist = null;
      }
    });
  }

  getPinchDist(touches) {
    const dx = touches[0].clientX - touches[1].clientX;
    const dy = touches[0].clientY - touches[1].clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  onPointerDown(e) {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    for (const node of this.nodes) {
      const dx = (x - this.offsetX) / this.scale - node.x;
      const dy = (y - this.offsetY) / this.scale - node.y;
      if (Math.sqrt(dx * dx + dy * dy) < node.radius + 4) {
        this.dragging = node;
        // Show word detail
        const word = this.words.find(w => w.id === node.id);
        if (word && window.showWordDetail) window.showWordDetail(word);
        return;
      }
    }
    this.panStart = { x: e.clientX, y: e.clientY };
  }

  onPointerMove(e) {
    if (this.dragging) {
      const rect = this.canvas.getBoundingClientRect();
      this.dragging.x = (e.clientX - rect.left - this.offsetX) / this.scale;
      this.dragging.y = (e.clientY - rect.top - this.offsetY) / this.scale;
    } else if (this.panStart) {
      const dx = e.clientX - this.panStart.x;
      const dy = e.clientY - this.panStart.y;
      this.offsetX += dx;
      this.offsetY += dy;
      this.panStart = { x: e.clientX, y: e.clientY };
    }
  }

  onPointerUp() {
    this.dragging = null;
    this.panStart = null;
  }

  onWheel(e) {
    e.preventDefault();
    this.scale = Math.max(0.3, Math.min(4, this.scale - e.deltaY * 0.001));
  }

  simulate() {
    // 1.1: Reduced center gravity, stronger edge attraction, balanced repulsion
    const centerX = this.width / 2 - this.offsetX;
    const centerY = this.height / 2 - this.offsetY;

    // Repulsion between all nodes — reduced to allow edges to pull nodes together
    for (let i = 0; i < this.nodes.length; i++) {
      for (let j = i + 1; j < this.nodes.length; j++) {
        const a = this.nodes[i];
        const b = this.nodes[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const force = 300 / (dist * dist);
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        a.vx -= fx;
        a.vy -= fy;
        b.vx += fx;
        b.vy += fy;
      }
    }

    // Attraction along edges — stronger to pull connected nodes together
    for (const edge of this.edges) {
      const dx = edge.target.x - edge.source.x;
      const dy = edge.target.y - edge.source.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const force = dist * 0.02;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      edge.source.vx += fx;
      edge.source.vy += fy;
      edge.target.vx -= fx;
      edge.target.vy -= fy;
    }

    // Very light center gravity — just to keep the graph from drifting
    for (const node of this.nodes) {
      if (node === this.dragging) continue;
      node.vx += (centerX - node.x) * 0.0003;
      node.vy += (centerY - node.y) * 0.0003;
      node.vx *= 0.88;
      node.vy *= 0.88;
      node.x += node.vx;
      node.y += node.vy;
    }
  }

  draw() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.save();
    ctx.translate(this.offsetX, this.offsetY);
    ctx.scale(this.scale, this.scale);

    // Draw edges
    for (const edge of this.edges) {
      ctx.beginPath();
      ctx.moveTo(edge.source.x, edge.source.y);
      ctx.lineTo(edge.target.x, edge.target.y);
      if (edge.type === 'solid') {
        ctx.strokeStyle = 'rgba(74,108,247,0.5)';
        ctx.setLineDash([]);
      } else if (edge.type === 'dashed') {
        ctx.strokeStyle = 'rgba(245,158,11,0.5)';
        ctx.setLineDash([8, 4]);
      } else {
        ctx.strokeStyle = 'rgba(16,185,129,0.5)';
        ctx.setLineDash([3, 5]);
      }
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Draw nodes
    for (const node of this.nodes) {
      ctx.beginPath();
      ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = '#4A6CF7';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Shadow
      ctx.shadowColor = 'rgba(0,0,0,0.06)';
      ctx.shadowBlur = 6;
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;

      // Label — smaller font to match smaller nodes
      ctx.fillStyle = '#1F2937';
      ctx.font = `600 ${Math.max(9, node.radius * 0.55)}px -apple-system, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(node.word, node.x, node.y);
    }

    ctx.restore();
  }

  animate() {
    if (!this.dragging) {
      this.simulate();
    }
    this.draw();
    this.animationId = requestAnimationFrame(() => this.animate());
  }

  destroy() {
    if (this.animationId) {
      cancelAnimationFrame(this.animationId);
    }
  }
}

// ===== UI =====
let currentCards = [];
let currentCardIndex = 0;
let graphView = null;

// Toast
function showToast(msg, type = 'info') {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = msg;
  document.body.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('closing');
    setTimeout(() => toast.remove(), 300);
  }, 2000);
}

// Modal
function showModal(content) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = content;
  document.body.appendChild(overlay);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal(overlay);
  });

  return overlay;
}

function closeModal(overlay) {
  overlay.classList.add('closing');
  const sheet = overlay.querySelector('.modal-sheet');
  if (sheet) sheet.classList.add('closing');
  setTimeout(() => overlay.remove(), 300);
}

// Add Word Modal
function showAddWordModal() {
  const content = `
    <div class="modal-sheet">
      <div class="modal-handle"></div>
      <div class="modal-title">添加单词</div>
      <div class="modal-limit-info" id="modal-limit-info"></div>
      <input type="text" class="modal-input" id="word-input" placeholder="输入英文单词..." autocomplete="off" autocapitalize="off" spellcheck="false">
      <div class="modal-actions">
        <button class="modal-btn modal-btn-cancel" id="btn-cancel">取消</button>
        <button class="modal-btn modal-btn-confirm" id="btn-add" disabled>添加</button>
      </div>
      <div class="modal-hint" id="modal-hint"></div>
    </div>
  `;

  const overlay = showModal(content);

  const input = document.getElementById('word-input');
  const btnAdd = document.getElementById('btn-add');
  const btnCancel = document.getElementById('btn-cancel');
  const hint = document.getElementById('modal-hint');
  const limitInfo = document.getElementById('modal-limit-info');

  (async () => {
    const remaining = await getTodayRemainingSlots();
    const dayCount = await getUserDayCount();
    const limit = getDailyLimit(dayCount);
    const added = limit - remaining;

    limitInfo.innerHTML = `今日限额：<strong>${added}/${limit}</strong> （每日 ${limit} 个）`;

    if (remaining <= 0) {
      input.disabled = true;
      input.placeholder = '今日限额已用完';
      hint.textContent = '明天再来添加新单词吧！';
      btnAdd.disabled = true;
    }
  })();

  input.addEventListener('input', () => {
    btnAdd.disabled = !input.value.trim();
    input.classList.remove('error');
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !btnAdd.disabled) {
      btnAdd.click();
    }
  });

  btnCancel.addEventListener('click', () => closeModal(overlay));

  btnAdd.addEventListener('click', async () => {
    const word = input.value.trim();
    if (!word) return;

    btnAdd.disabled = true;
    btnAdd.textContent = '验证中...';

    const result = await validateWord(word);

    if (result.valid) {
      await addWord(word, result.data);
      closeModal(overlay);
      showToast('添加成功！', 'success');
      await refreshUI();
      await checkAndNotifyAchievements();
    } else {
      input.classList.add('error');
      showToast(result.error, 'error');
      btnAdd.disabled = false;
      btnAdd.textContent = '添加';
      setTimeout(() => input.classList.remove('error'), 500);
    }
  });

  setTimeout(() => input.focus(), 350);
}

// Show word detail
function showWordDetail(word) {
  const defsHTML = word.definitions.map(d => `
    <div class="word-def">
      <span class="word-def-type">${d.partOfSpeech}</span>
      <div class="word-def-text">${d.definition}</div>
      ${d.example ? `<div class="word-def-example">"${d.example}"</div>` : ''}
    </div>
  `).join('');

  const modal = document.createElement('div');
  modal.className = 'word-detail-modal';
  modal.innerHTML = `
    <div class="word-detail-card">
      <button class="word-detail-close">&times;</button>
      <div class="word-detail-word">${word.word}</div>
      ${word.phonetic ? `<div class="word-detail-phonetic">${word.phonetic}</div>` : ''}
      <div class="word-detail-defs">${defsHTML || '<p style="color:#9CA3AF">暂无释义</p>'}</div>
    </div>
  `;
  document.body.appendChild(modal);

  modal.querySelector('.word-detail-close').addEventListener('click', () => modal.remove());
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.remove();
  });
}
window.showWordDetail = showWordDetail;

// ===== Card Rendering =====
function renderCards() {
  const cardArea = document.getElementById('card-area');
  if (!currentCards.length) {
    cardArea.innerHTML = `
      <div class="empty-state">
        <span class="icon">📝</span>
        <h3>还没有单词</h3>
        <p>点击下方"输入资产"按钮<br>添加你的第一个英语生词吧！</p>
      </div>
    `;
    return;
  }

  cardArea.innerHTML = '';
  currentCardIndex = 0;

  function renderCard(index) {
    if (index >= currentCards.length) {
      // Regenerate cards
      generateSentenceCards(5).then(cards => {
        currentCards = cards;
        currentCardIndex = 0;
        renderCard(0);
      });
      return;
    }

    const card = currentCards[index];
    const cardEl = document.createElement('div');
    cardEl.className = 'sentence-card';
    cardEl.innerHTML = `
      <div class="card-number">例句 ${index + 1} / ${currentCards.length}</div>
      <div class="card-words">
        ${card.words.map(w => `<span class="card-word-tag">${w.word}</span>`).join('')}
      </div>
      <div class="card-sentence">${card.sentenceHTML}</div>
      <div class="swipe-hint"><span>←</span> 左滑切换 <span>→</span></div>
    `;

    // Touch swipe
    let startX = 0;
    let startY = 0;
    let isDragging = false;

    cardEl.addEventListener('touchstart', (e) => {
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      isDragging = true;
    });

    cardEl.addEventListener('touchmove', (e) => {
      if (!isDragging) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (Math.abs(dx) > Math.abs(dy)) {
        e.preventDefault();
        cardEl.style.transform = `translateX(${dx}px) rotate(${dx * 0.05}deg)`;
        cardEl.style.transition = 'none';
      }
    });

    cardEl.addEventListener('touchend', (e) => {
      if (!isDragging) return;
      isDragging = false;
      const dx = e.changedTouches[0].clientX - startX;
      cardEl.style.transition = 'transform 0.4s cubic-bezier(0.25, 0.46, 0.45, 0.94)';

      if (Math.abs(dx) > 60) {
        const dir = dx > 0 ? 'right' : 'left';
        cardEl.classList.add(`swiping-${dir}`);
        setTimeout(() => {
          cardEl.remove();
          renderCard(index + 1);
        }, 400);
      } else {
        cardEl.style.transform = '';
      }
    });

    // Mouse drag
    cardEl.addEventListener('mousedown', (e) => {
      startX = e.clientX;
      isDragging = true;
    });

    cardEl.addEventListener('mousemove', (e) => {
      if (!isDragging) return;
      const dx = e.clientX - startX;
      cardEl.style.transform = `translateX(${dx}px) rotate(${dx * 0.05}deg)`;
      cardEl.style.transition = 'none';
    });

    cardEl.addEventListener('mouseup', (e) => {
      if (!isDragging) return;
      isDragging = false;
      const dx = e.clientX - startX;
      cardEl.style.transition = 'transform 0.4s cubic-bezier(0.25, 0.46, 0.45, 0.94)';

      if (Math.abs(dx) > 60) {
        const dir = dx > 0 ? 'right' : 'left';
        cardEl.classList.add(`swiping-${dir}`);
        setTimeout(() => {
          cardEl.remove();
          renderCard(index + 1);
        }, 400);
      } else {
        cardEl.style.transform = '';
      }
    });

    cardEl.addEventListener('mouseleave', () => {
      if (isDragging) {
        isDragging = false;
        cardEl.style.transition = 'transform 0.4s cubic-bezier(0.25, 0.46, 0.45, 0.94)';
        cardEl.style.transform = '';
      }
    });

    cardArea.appendChild(cardEl);
  }

  renderCard(0);
}

// ===== Assets Page =====
let currentListTab = 'list';

function showAssetsPage() {
  const existing = document.querySelector('.page');
  if (existing) existing.remove();

  const page = document.createElement('div');
  page.className = 'page';
  page.id = 'assets-page';
  page.innerHTML = `
    <div class="page-header">
      <button class="page-back" id="assets-back">←</button>
      <div class="page-title">单词资产</div>
      <button class="export-btn" id="btn-export" title="导出单词">📤</button>
    </div>
    <div class="tabs">
      <button class="tab active" data-tab="list">列表</button>
      <button class="tab" data-tab="graph">关系图谱</button>
    </div>
    <div class="word-list" id="word-list-container"></div>
    <div class="graph-container" id="graph-container" style="display:none;">
      <canvas id="graph-canvas"></canvas>
      <div class="graph-legend">
        <div class="graph-legend-item"><span class="legend-line solid"></span> 名词</div>
        <div class="graph-legend-item"><span class="legend-line dashed"></span> 动词</div>
        <div class="graph-legend-item"><span class="legend-line dotted"></span> 形容词</div>
      </div>
    </div>
  `;

  document.querySelector('.app-container').appendChild(page);

  // Export button
  document.getElementById('btn-export').addEventListener('click', () => showExportOptions());

  // Back button
  document.getElementById('assets-back').addEventListener('click', () => {
    page.classList.add('closing');
    setTimeout(() => page.remove(), 300);
  });

  // Tab switching
  page.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      page.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      currentListTab = tab.dataset.tab;
      if (currentListTab === 'list') {
        document.getElementById('word-list-container').style.display = '';
        document.getElementById('graph-container').style.display = 'none';
        if (graphView) { graphView.destroy(); graphView = null; }
      } else {
        document.getElementById('word-list-container').style.display = 'none';
        document.getElementById('graph-container').style.display = '';
        renderGraph();
      }
    });
  });

  renderWordList();
}

async function renderWordList() {
  const container = document.getElementById('word-list-container');
  if (!container) return;

  const words = await dbGetAll('words');
  if (words.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <span class="icon">📭</span>
        <h3>还没有单词资产</h3>
        <p>添加单词后这里会显示你的单词列表</p>
      </div>
    `;
    return;
  }

  container.innerHTML = words.reverse().map(w => `
    <div class="word-item" data-id="${w.id}">
      <div class="word-item-header">
        <div>
          <span class="word-text">${w.word}</span>
          ${w.phonetic ? `<span class="word-phonetic">${w.phonetic}</span>` : ''}
        </div>
        <span class="word-expand">▼</span>
      </div>
      <div class="word-detail">
        ${w.definitions.map(d => `
          <div class="word-def">
            <span class="word-def-type">${d.partOfSpeech}</span>
            <div class="word-def-text">${d.definition}</div>
            ${d.example ? `<div class="word-def-example">"${d.example}"</div>` : ''}
          </div>
        `).join('')}
      </div>
    </div>
  `).join('');

  container.querySelectorAll('.word-item').forEach(item => {
    item.addEventListener('click', () => {
      item.classList.toggle('expanded');
    });
  });
}

async function renderGraph() {
  if (graphView) { graphView.destroy(); graphView = null; }

  const canvas = document.getElementById('graph-canvas');
  if (!canvas) return;

  const words = await updateGraphSentences();
  if (words.length === 0) return;

  graphView = new WordGraph(canvas, words);
}

// Update graph sentences co-occurrence
async function updateGraphSentences() {
  const words = await dbGetAll('words');
  const sentences = await dbGetAll('sentences');
  for (const word of words) {
    word.sentenceIds = sentences
      .filter(s => s.wordIds && s.wordIds.includes(word.id))
      .map(s => s.id);
  }
  // We don't persist this, it's just for graph building
  return words;
}

// ===== Export Functions =====
function showExportOptions() {
  const content = `
    <div class="modal-sheet">
      <div class="modal-handle"></div>
      <div class="modal-title">导出单词资产</div>
      <div class="modal-actions" style="flex-direction:column;gap:10px">
        <button class="modal-btn modal-btn-confirm" id="btn-export-csv">📊 导出为 CSV</button>
        <button class="modal-btn modal-btn-confirm" id="btn-export-md" style="background:var(--success)">📝 导出为 Markdown</button>
        <button class="modal-btn modal-btn-cancel" id="btn-export-cancel">取消</button>
      </div>
    </div>
  `;

  const overlay = showModal(content);

  document.getElementById('btn-export-cancel').addEventListener('click', () => closeModal(overlay));
  document.getElementById('btn-export-csv').addEventListener('click', async () => {
    await exportWords('csv');
    closeModal(overlay);
  });
  document.getElementById('btn-export-md').addEventListener('click', async () => {
    await exportWords('md');
    closeModal(overlay);
  });
}

async function exportWords(format) {
  const words = await dbGetAll('words');
  if (words.length === 0) {
    showToast('没有单词可导出', 'error');
    return;
  }

  let content, filename, mimeType;

  if (format === 'csv') {
    // CSV header
    content = 'Word,Phonetic,PartOfSpeech,Definition,Example,DateAdded\n';
    for (const w of words) {
      for (const d of w.definitions) {
        content += `"${w.word}","${w.phonetic || ''}","${d.partOfSpeech}","${(d.definition || '').replace(/"/g, '""')}","${(d.example || '').replace(/"/g, '""')}","${w.dateAdded}"\n`;
      }
      if (w.definitions.length === 0) {
        content += `"${w.word}","${w.phonetic || ''}","","","","${w.dateAdded}"\n`;
      }
    }
    filename = `wordbloom-words-${todayStr()}.csv`;
    mimeType = 'text/csv;charset=utf-8';
  } else {
    // Markdown format
    content = `# WordBloom 单词资产\n\n> 导出日期：${todayStr()}\n> 总计：${words.length} 个单词\n\n---\n\n`;
    for (const w of words) {
      content += `## ${w.word}\n\n`;
      if (w.phonetic) content += `**音标**：${w.phonetic}\n\n`;
      if (w.definitions.length > 0) {
        content += `| 词性 | 释义 | 例句 |\n|------|------|------|\n`;
        for (const d of w.definitions) {
          content += `| ${d.partOfSpeech} | ${d.definition} | ${d.example || '-'} |\n`;
        }
      }
      content += `\n*添加日期：${w.dateAdded}*\n\n---\n\n`;
    }
    filename = `wordbloom-words-${todayStr()}.md`;
    mimeType = 'text/markdown;charset=utf-8';
  }

  // Download
  const blob = new Blob(['\uFEFF' + content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  showToast(`已导出 ${words.length} 个单词`, 'success');
}

// ===== Achievements Page =====
function showAchievementsPage() {
  const existing = document.querySelector('.page');
  if (existing) existing.remove();

  const page = document.createElement('div');
  page.className = 'page';
  page.id = 'achievements-page';
  page.innerHTML = `
    <div class="page-header">
      <button class="page-back" id="ach-back">←</button>
      <div class="page-title">成就</div>
    </div>
    <div class="achievements-grid" id="achievements-grid"></div>
  `;

  document.querySelector('.app-container').appendChild(page);

  document.getElementById('ach-back').addEventListener('click', () => {
    page.classList.add('closing');
    setTimeout(() => page.remove(), 300);
  });

  renderAchievements();
}

async function renderAchievements() {
  const grid = document.getElementById('achievements-grid');
  if (!grid) return;

  const state = await getAchievementState();
  const allAchievements = await dbGetAll('achievements');

  grid.innerHTML = ACHIEVEMENTS.map(ach => {
    const stored = allAchievements.find(a => a.id === ach.id);
    const unlocked = stored ? stored.unlocked : false;
    const unlockedDate = stored ? stored.unlockedDate : null;
    const locked = !unlocked;
    const isNew = unlocked && unlockedDate === todayStr();

    return `
      <div class="achievement-card ${locked ? 'locked' : 'unlocked'} ${isNew ? 'new-unlock' : ''}">
        <span class="achievement-icon">${ach.icon}</span>
        <div class="achievement-name">${ach.name}</div>
        <div class="achievement-desc">${ach.desc}</div>
        ${unlockedDate ? `<div class="achievement-date">${unlockedDate}</div>` : ''}
      </div>
    `;
  }).join('');
}

// ===== New achievement notification =====
async function checkAndNotifyAchievements() {
  const newlyUnlocked = await checkAchievements();
  if (newlyUnlocked.length > 0) {
    for (const ach of newlyUnlocked) {
      showToast(`${ach.icon} 成就解锁：${ach.name}！`, 'info');
    }
    // Update badge
    updateAchievementBadge();
  }
}

async function updateAchievementBadge() {
  const badge = document.getElementById('ach-badge');
  if (!badge) return;
  const allAchievements = await dbGetAll('achievements');
  const newCount = allAchievements.filter(a => a.unlocked && a.unlockedDate === todayStr()).length;
  if (newCount > 0) {
    badge.textContent = newCount;
    badge.style.display = 'flex';
  } else {
    badge.style.display = 'none';
  }
}

// ===== Main UI Refresh =====
async function refreshUI() {
  // Update daily limit display
  const dayCount = await getUserDayCount();
  const limit = getDailyLimit(dayCount);
  const remaining = await getTodayRemainingSlots();
  const added = limit - remaining;

  const btnAdd = document.getElementById('btn-add-word');
  if (btnAdd) {
    if (remaining <= 0) {
      btnAdd.classList.add('limit-reached');
      btnAdd.innerHTML = `✕ 今日已满`;
    } else {
      btnAdd.classList.remove('limit-reached');
      btnAdd.innerHTML = `+ 输入资产 <span style="font-size:12px;opacity:0.8">${added}/${limit}</span>`;
    }
  }

  // Update word count badge
  const countBadge = document.getElementById('word-count');
  if (countBadge) {
    const words = await dbGetAll('words');
    countBadge.textContent = words.length;
  }

  // Regenerate cards
  currentCards = await generateSentenceCards(5);
  renderCards();

  // Update streak
  await updateStreakDisplay();

  // Check achievements
  await updateAchievementBadge();
}

async function updateStreakDisplay() {
  const streak = await calculateStreak();
  const streakCount = document.getElementById('streak-count');
  const streakDots = document.getElementById('streak-dots');

  if (streakCount) {
    streakCount.textContent = streak > 0 ? `🔥 ${streak}天` : '';
  }

  if (streakDots) {
    const dots = streakDots.querySelectorAll('.streak-dot');
    dots.forEach((dot, i) => {
      dot.classList.remove('active', 'today');
      if (i < streak) dot.classList.add('active');
      if (i === streak - 1) dot.classList.add('today');
    });
  }
}

// ===== Install Prompt =====
let deferredPrompt;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  showInstallPrompt();
});

function showInstallPrompt() {
  const existing = document.querySelector('.install-prompt');
  if (existing) return;
  if (localStorage.getItem('installPromptDismissed')) return;
  if (window.matchMedia('(display-mode: standalone)').matches) return;

  const prompt = document.createElement('div');
  prompt.className = 'install-prompt';
  prompt.innerHTML = `
    <span class="install-prompt-text">添加到主屏幕，随时随地记单词</span>
    <button class="install-prompt-btn" id="install-btn">安装</button>
    <button class="install-prompt-close" id="install-close">✕</button>
  `;
  document.body.appendChild(prompt);

  document.getElementById('install-btn').addEventListener('click', async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const result = await deferredPrompt.userChoice;
      deferredPrompt = null;
    }
    prompt.remove();
  });

  document.getElementById('install-close').addEventListener('click', () => {
    localStorage.setItem('installPromptDismissed', '1');
    prompt.remove();
  });
}

// ===== Init =====
async function init() {
  await openDB();
  await initAchievements();

  // Register SW
  if ('serviceWorker' in navigator) {
    try {
      await navigator.serviceWorker.register('/sw.js');
    } catch (e) {
      // Silently continue
    }
  }

  // Bind buttons
  document.getElementById('btn-add-word').addEventListener('click', async () => {
    const remaining = await getTodayRemainingSlots();
    if (remaining <= 0) {
      showToast('今日限额已用完，明天再来！', 'error');
      return;
    }
    showAddWordModal();
  });

  document.getElementById('btn-assets').addEventListener('click', () => {
    showAssetsPage();
  });

  document.getElementById('btn-achievements').addEventListener('click', () => {
    showAchievementsPage();
  });

  // Initial render
  await refreshUI();
  await checkAndNotifyAchievements();
}

// Start app
document.addEventListener('DOMContentLoaded', init);