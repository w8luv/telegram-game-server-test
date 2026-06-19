// ============================================
// === ДАННЫЕ ===
// ============================================
const ANIMALS_LIST = ['Утка', 'Кот', 'Собака', 'Кролик', 'Лиса', 'Панда'];
const ANIMALS_EMOJI = {
  'Утка': '🦆','Кот':'🐱','Собака':'🐶','Кролик':'🐰','Лиса':'🦊','Панда':'🐼'
};
const RARITY_ORDER = ['common','uncommon','rare','epic'];
const RARITY_LABELS = { common:'Обычный', uncommon:'Необычный', rare:'Редкий', epic:'Эпический' };
const RARITY_COLORS = { common:'#8e8e8e', uncommon:'#4caf50', rare:'#2196f3', epic:'#9c27b0' };
const RARITY_INCOME = { common:1, uncommon:5, rare:10, epic:25 };

const API_URL = '/api';
let player = {
  username: 'Игрок',
  level: 1,
  experience: 0,
  coins: 10000,
  animals: [],
  maxAnimals: 5,
  paidSlots: 0,
  nextSlotPrice: 100,
  marketListings: []
};
let telegramId = '';
let initData = '';
let displayCoins = 10000; // визуальное значение для "живого" счётчика
let tickerInterval = null;
let syncInterval = null;

// ============================================
// === ПОЛУЧЕНИЕ ДАННЫХ ИЗ TELEGRAM ===
// ============================================
function getTelegramInitData() {
    if (window.Telegram && window.Telegram.WebApp) {
        const tg = window.Telegram.WebApp;
        tg.ready();
        tg.expand();
        initData = tg.initData;
        const user = tg.initDataUnsafe?.user;
        
        console.log('🔍 initData:', initData ? '✅ Есть' : '❌ Нет');
        console.log('🔍 user:', user);
        
        if (user && user.id) {
            telegramId = user.id.toString();
            player.username = user.username || user.first_name || 'Игрок';
            console.log('✅ Telegram ID:', telegramId);
            console.log('✅ Имя из Telegram:', player.username);
            return initData;
        }
    }
    return null;
}

// ============================================
// === ЗАГРУЗКА С СЕРВЕРА ===
// ============================================
async function loadFromServer() {
    const data = getTelegramInitData();
    
    // Если нет initData — показываем ошибку и не создаём левый аккаунт
    if (!data) {
        console.error('❌ Нет данных от Telegram!');
        showToast('❌ Ошибка: игра должна открываться через бота');
        document.getElementById('username').textContent = '⚠️ Ошибка';
        return false;
    }
    
    try {
        const resp = await fetch(`${API_URL}/init`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ initData: data })
        });
        const result = await resp.json();
        if (result.success) {
            Object.assign(player, result.user);
            player.telegramId = result.user.telegramId;
            displayCoins = player.coins;
            console.log('✅ Загружен игрок:', player.username, 'монет:', player.coins);
            updateUI();
            renderAnimals();
            renderBreedButton();
            renderSlotButton();
            startIncomeTicker();
            startSyncInterval();
            return true;
        } else if (resp.status === 403 && result.error && result.error.includes('заблокирован')) {
            console.error('🚫 Аккаунт заблокирован');
            document.body.innerHTML = `
                <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;
                  height:100vh;text-align:center;padding:24px;gap:12px;">
                  <div style="font-size:56px;">🚫</div>
                  <div style="font-size:18px;font-weight:600;">Доступ заблокирован</div>
                  <div style="color:#888;font-size:14px;max-width:280px;">
                    Ваш аккаунт заблокирован администратором. Если вы считаете, что это ошибка, обратитесь в поддержку.
                  </div>
                </div>
            `;
            return false;
        } else {
            console.error('❌ Ошибка сервера:', result.error);
            showToast('❌ ' + result.error);
            return false;
        }
    } catch (e) {
        console.error('❌ Load error:', e);
        showToast('❌ Ошибка подключения к серверу');
        return false;
    }
}

// ============================================
// === ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ===
// ============================================
function getLevelExp(lvl) { return lvl * 15 + 20; }
function getRarityColor(r) { return RARITY_COLORS[r] || '#888'; }
function getRandomAnimal(rarity) {
  const name = ANIMALS_LIST[Math.floor(Math.random() * ANIMALS_LIST.length)];
  return {
    id: `${name}_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
    name, rarity, emoji: ANIMALS_EMOJI[name],
    hourlyIncome: RARITY_INCOME[rarity]
  };
}
function getRandomRarity(boxType) {
  if (boxType === 'common') {
    return Math.random() < 0.6 ? 'common' : 'uncommon';
  } else {
    const r = Math.random();
    if (r < 0.3) return 'common';
    if (r < 0.7) return 'uncommon';
    return 'rare';
  }
}
function getNextRarity(r) {
  const idx = RARITY_ORDER.indexOf(r);
  return idx < RARITY_ORDER.length - 1 ? RARITY_ORDER[idx + 1] : null;
}
function renderSlotButton() {
  const btn = document.getElementById('slotBtn');
  if (!btn) return;
  btn.innerHTML = `+1 место в инвентаре (${player.animals.length}/${player.maxAnimals}) — 🪙 ${player.nextSlotPrice}`;
}

function calcIncome(animals) {
  let total = 0;
  animals.forEach(a => total += RARITY_INCOME[a.rarity]);
  return total;
}

// "Живой" счётчик: каждую секунду добавляет на экран долю часового дохода.
// Реальные монеты считает и сохраняет сервер — это только визуальный эффект.
function startIncomeTicker() {
  if (tickerInterval) clearInterval(tickerInterval);
  tickerInterval = setInterval(() => {
    const hourly = calcIncome(player.animals);
    if (hourly > 0) {
      displayCoins += hourly / 3600;
      document.getElementById('coins').textContent = Math.floor(displayCoins);
    }
  }, 1000);
}

// Раз в 20 секунд тихо отправляем запрос на сервер, чтобы зафиксировать
// накопленный доход в базе (даже если человек ничего не нажимал).
function startSyncInterval() {
  if (syncInterval) clearInterval(syncInterval);
  syncInterval = setInterval(async () => {
    try {
      const resp = await fetch(`${API_URL}/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ initData })
      });
      const data = await resp.json();
      if (data.success) {
        player.coins = data.coins;
        displayCoins = data.coins;
      }
    } catch (e) {
      console.error('Sync error:', e);
    }
  }, 20000);
}
function getBoxChances(boxType) {
  if (boxType === 'common') {
    return [
      { rarity:'common', label:'Обычный', chance:'60%' },
      { rarity:'uncommon', label:'Необычный', chance:'40%' }
    ];
  } else {
    return [
      { rarity:'common', label:'Обычный', chance:'30%' },
      { rarity:'uncommon', label:'Необычный', chance:'40%' },
      { rarity:'rare', label:'Редкий', chance:'30%' }
    ];
  }
}

// ============================================
// === ИГРОВЫЕ ФУНКЦИИ ===
// ============================================
function openBox(boxType) {
  const price = boxType === 'common' ? 1000 : 5000;
  const chances = getBoxChances(boxType);
  const boxName = boxType === 'common' ? 'Обычная коробка' : '💎 Премиум коробка';
  let html = '<div class="chances">';
  chances.forEach(c => {
    html += `<div><span style="color:${getRarityColor(c.rarity)};font-weight:600;">${c.label}</span> — ${c.chance}</div>`;
  });
  html += '</div>';
  showModal('🎁 Открыть коробку', `
    <div class="modal-content">
      <div style="font-size:48px;margin:8px 0;">${boxType === 'common' ? '📦' : '💎'}</div>
      <h3>${boxName}</h3>
      <div style="color:#ffd54f;margin:8px 0;">Цена: ${price} 🪙</div>
      ${html}
      <div style="display:flex;gap:10px;margin-top:12px;">
        <button class="btn" onclick="confirmOpenBox('${boxType}')" style="flex:1;">Купить</button>
        <button class="btn btn-danger" onclick="closeModal()" style="flex:1;">Отмена</button>
      </div>
    </div>
  `);
}

async function confirmOpenBox(boxType) {
  closeModal();
  try {
    const resp = await fetch(`${API_URL}/open-box`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData, boxType })
    });
    const data = await resp.json();
    if (!data.success) { showToast('❌ ' + data.error); return; }
    Object.assign(player, {
      coins: data.coins,
      level: data.level,
      experience: data.experience,
      maxExperience: data.maxExperience,
      hourlyIncome: data.hourlyIncome,
      animals: data.animals
    });
    updateUI();
    renderAnimals();
    renderBreedButton();
    renderSlotButton();
    showModal('🎁 Вы получили!', `
      <div class="modal-content">
        <div class="emoji-big">${data.animal.emoji}</div>
        <h3>${data.animal.name}</h3>
        <div style="color:${getRarityColor(data.animal.rarity)};font-weight:600;font-size:18px;">
          ${RARITY_LABELS[data.animal.rarity]}
        </div>
        <div style="color:#ffd54f;margin:8px 0;">💰 ${data.animal.hourlyIncome} монет/час</div>
        ${data.leveledUp ? '<div style="color:#ffd54f;font-size:18px;margin-top:8px;">🎉 УРОВЕНЬ ПОВЫШЕН!</div>' : ''}
        <button class="btn" onclick="closeModal()">Отлично!</button>
      </div>
    `);
  } catch (e) { showToast('❌ Ошибка сервера'); }
}

async function breedAnimal(animalId) {
  try {
    const resp = await fetch(`${API_URL}/breed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData, animalId })
    });
    const data = await resp.json();
    if (!data.success) { showToast('❌ ' + data.error); return; }
    Object.assign(player, {
      coins: data.coins,
      level: data.level,
      experience: data.experience,
      maxExperience: data.maxExperience,
      hourlyIncome: data.hourlyIncome,
      animals: data.animals
    });
    updateUI();
    renderAnimals();
    renderBreedButton();
    renderSlotButton();
    let content;
    if (data.successBreed) {
      content = `
        <div class="modal-content">
          <div style="font-size:48px;margin:12px 0;">✨</div>
          <h3>Скрещивание успешно!</h3>
          <div style="font-size:48px;margin:12px 0;">${data.resultAnimal.emoji}</div>
          <div>${data.resultAnimal.name}</div>
          <div style="color:${getRarityColor(data.resultAnimal.rarity)};font-weight:600;font-size:16px;">
            ${RARITY_LABELS[data.resultAnimal.rarity]}
          </div>
          <div style="color:#ffd54f;margin:8px 0;">💰 ${data.resultAnimal.hourlyIncome} монет/час</div>
          ${data.expGain > 0 ? `<div style="color:#4fc3f7;">+${data.expGain} опыта</div>` : ''}
          <button class="btn" onclick="closeModal()">Отлично!</button>
        </div>
      `;
    } else {
      content = `
        <div class="modal-content">
          <div style="font-size:48px;margin:12px 0;">😔</div>
          <h3>Неудача...</h3>
          <div style="color:#888;margin:12px 0;">Два зверя сгорели, один остался</div>
          <button class="btn btn-danger" onclick="closeModal()">Жаль...</button>
        </div>
      `;
    }
    showModal('🧬 Скрещивание', content);
  } catch (e) { showToast('❌ Ошибка сервера'); }
}

async function buySlot() {
  try {
    const resp = await fetch(`${API_URL}/buy-slot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData })
    });
    const data = await resp.json();
    if (!data.success) { showToast('❌ ' + data.error); return; }
    player.coins = data.coins;
    player.maxAnimals = data.maxAnimals;
    player.paidSlots = data.paidSlots;
    player.nextSlotPrice = data.nextSlotPrice;
    updateUI();
    renderAnimals();
    renderBreedButton();
    renderSlotButton();
    showToast(`✅ Куплено место! Теперь ${data.maxAnimals} мест`);
  } catch (e) { showToast('❌ Ошибка сервера'); }
}

// ============================================
// === РЫНОК ===
// ============================================
function openSellModal(animalId) {
  const animal = player.animals.find(a => a.id === animalId);
  if (!animal) return;
  showModal('💰 Продажа на рынке', `
    <div class="modal-content">
      <div class="emoji-big">${animal.emoji}</div>
      <h3>${animal.name}</h3>
      <div style="color:${getRarityColor(animal.rarity)};font-weight:600;">${RARITY_LABELS[animal.rarity]}</div>
      <div style="margin:14px 0;">
        <input type="number" id="sellPriceInput" placeholder="Введите цену" min="1"
          style="width:100%;padding:10px;border-radius:10px;border:1px solid rgba(255,255,255,0.15);
          background:rgba(255,255,255,0.07);color:#fff;font-size:15px;text-align:center;"
          oninput="updateSellPreview()">
      </div>
      <div class="chances" id="sellPreview" style="text-align:left;">
        Комиссия рынка: 10%<br>
        Вы получите: <span style="color:#ffd54f;font-weight:600;">— 🪙</span>
      </div>
      <div style="display:flex;gap:10px;margin-top:12px;">
        <button class="btn" style="flex:1;" onclick="confirmListForSale('${animalId}')">Выставить</button>
        <button class="btn btn-danger" style="flex:1;" onclick="closeModal()">Отмена</button>
      </div>
    </div>
  `);
  setTimeout(() => document.getElementById('sellPriceInput')?.focus(), 50);
}

function updateSellPreview() {
  const input = document.getElementById('sellPriceInput');
  const preview = document.getElementById('sellPreview');
  const price = parseInt(input.value);
  if (!price || isNaN(price) || price < 1) {
    preview.innerHTML = `Комиссия рынка: 10%<br>Вы получите: <span style="color:#ffd54f;font-weight:600;">— 🪙</span>`;
    return;
  }
  const commission = Math.floor(price * 0.1);
  const youGet = price - commission;
  preview.innerHTML = `
    Цена для покупателя: ${price} 🪙<br>
    Комиссия рынка (10%): −${commission} 🪙<br>
    Вы получите: <span style="color:#ffd54f;font-weight:600;">${youGet} 🪙</span>
  `;
}

async function confirmListForSale(animalId) {
  const input = document.getElementById('sellPriceInput');
  const price = parseInt(input.value);
  if (!price || isNaN(price) || price < 1) { showToast('❌ Введите корректную цену'); return; }
  try {
    const resp = await fetch(`${API_URL}/market/list`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData, animalId, price })
    });
    const data = await resp.json();
    if (!data.success) { showToast('❌ ' + data.error); return; }
    player.marketListings = data.marketListings;
    player.animals = data.animals;
    player.coins = data.coins;
    updateUI();
    renderAnimals();
    renderBreedButton();
    renderSlotButton();
    closeModal();
    showToast('✅ Зверь выставлен на продажу!');
    switchMarketTab('my');
  } catch (e) { showToast('❌ Ошибка сервера'); }
}

async function unlistFromMarket(listingId) {
  if (!confirm('Вернуть зверя с продажи?')) return;
  try {
    const resp = await fetch(`${API_URL}/market/unlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData, listingId })
    });
    const data = await resp.json();
    if (!data.success) { showToast('❌ ' + data.error); return; }
    player.animals = data.animals;
    player.marketListings = data.marketListings;
    updateUI();
    renderAnimals();
    renderBreedButton();
    renderSlotButton();
    switchMarketTab('my');
    showToast('✅ Зверь возвращен в инвентарь');
  } catch (e) { showToast('❌ Ошибка сервера'); }
}

async function buyFromMarket(listingId, sellerId, price) {
  if (!confirm(`Купить за ${price} монет?`)) return;
  try {
    const resp = await fetch(`${API_URL}/market/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData, listingId, sellerId })
    });
    const data = await resp.json();
    if (!data.success) { showToast('❌ ' + data.error); return; }
    player.coins = data.coins;
    player.animals = data.animals;
    updateUI();
    renderAnimals();
    renderBreedButton();
    renderSlotButton();
    switchMarketTab('buy');
    showToast('✅ Покупка успешна!');
  } catch (e) { showToast('❌ Ошибка сервера'); }
}

// ============================================
// === UI ОТРИСОВКА ===
// ============================================
function updateUI() {
  document.getElementById('username').textContent = player.username;
  document.getElementById('level').textContent = player.level;
  const maxExp = getLevelExp(player.level);
  document.getElementById('expDisplay').textContent = `${player.experience}/${maxExp}`;
  displayCoins = player.coins;
  document.getElementById('coins').textContent = Math.floor(player.coins);
  document.getElementById('hourlyIncome').textContent = calcIncome(player.animals);
  document.getElementById('animalCount').textContent = player.animals.length;
  document.getElementById('expBar').style.width = `${Math.min((player.experience/maxExp)*100, 100)}%`;
}

function renderAnimals() {
  const container = document.getElementById('animalsContainer');
  if (player.animals.length === 0) {
    container.innerHTML = `
      <div style="grid-column:1/-1;text-align:center;color:#888;padding:20px;">
        <div style="font-size:48px;margin-bottom:8px;">🐾</div>
        У вас пока нет зверей<br>Откройте коробку!
      </div>
    `;
    return;
  }
  const grouped = {};
  player.animals.forEach(a => {
    const key = `${a.name}_${a.rarity}`;
    if (!grouped[key]) grouped[key] = { ...a, count: 0, ids: [] };
    grouped[key].count++;
    grouped[key].ids.push(a.id);
  });
  let html = '';
  Object.values(grouped).forEach(g => {
    html += `
      <div class="animal-card">
        ${g.count > 1 ? `<div class="animal-count">×${g.count}</div>` : ''}
        <div class="animal-emoji">${g.emoji}</div>
        <div class="animal-name">${g.name}</div>
        <div class="animal-rarity" style="background:${getRarityColor(g.rarity)};">${RARITY_LABELS[g.rarity]}</div>
        <div class="animal-income">💰 ${g.hourlyIncome}/ч</div>
      </div>
    `;
  });
  container.innerHTML = html;
}

function renderBreedButton() {
  const container = document.getElementById('breedContainer');
  if (player.animals.length < 3) { container.innerHTML = ''; return; }
  const grouped = {};
  player.animals.forEach(a => {
    const key = `${a.name}_${a.rarity}`;
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push(a.id);
  });
  let breedable = null;
  for (const [key, ids] of Object.entries(grouped)) {
    if (ids.length >= 3) {
      const rarity = key.split('_')[1];
      if (rarity !== 'epic') { breedable = ids[0]; break; }
    }
  }
  if (breedable) {
    container.innerHTML = `
      <div style="margin-top:12px;">
        <button class="breed-btn" onclick="breedAnimal('${breedable}')">🧬 Скрестить (3 одинаковых)</button>
        <div style="font-size:11px;color:#888;text-align:center;margin-top:4px;">Шанс успеха 50%</div>
      </div>
    `;
  } else {
    container.innerHTML = '';
  }
}

// ============================================
// === РЫНОК (вкладки) ===
// ============================================
async function switchMarketTab(tab) {
  document.querySelectorAll('.market-tab').forEach(el => {
    el.classList.toggle('active', el.dataset.tab === tab);
  });
  const container = document.getElementById('marketContent');
  if (tab === 'buy') await renderBuyTab(container);
  else if (tab === 'sell') renderSellTab(container);
  else if (tab === 'my') renderMyListingsTab(container);
}

async function renderBuyTab(container) {
  try {
    const resp = await fetch(`${API_URL}/market/listings`);
    const data = await resp.json();
    if (!data.success || data.listings.length === 0) {
      container.innerHTML = `<div class="empty-state"><div class="emoji">🏪</div><div>Никто ничего не продает</div></div>`;
      return;
    }
    let html = '<div class="scrollable">';
    data.listings.forEach(l => {
      html += `
        <div class="listing-card">
          <div class="listing-info">
            <span style="font-size:24px;">${l.animal.emoji}</span>
            <div>
              <div style="font-weight:500;">${l.animal.name}</div>
              <div style="font-size:12px;color:${getRarityColor(l.animal.rarity)};">${RARITY_LABELS[l.animal.rarity]}</div>
              <div style="font-size:11px;color:#888;">от ${l.sellerName}</div>
            </div>
          </div>
          <div>
            <div class="listing-price">${l.price} 🪙</div>
            <button class="btn-small" style="background:#4fc3f7;margin-top:4px;" onclick="buyFromMarket('${l.listingId}','${l.sellerId}',${l.price})">Купить</button>
          </div>
        </div>
      `;
    });
    html += '</div>';
    container.innerHTML = html;
  } catch (e) {
    container.innerHTML = '<div class="empty-state">Ошибка загрузки</div>';
  }
}

function renderSellTab(container) {
  if (player.animals.length === 0) {
    container.innerHTML = `<div class="empty-state"><div class="emoji">🐾</div><div>Нет зверей для продажи</div></div>`;
    return;
  }
  if (player.marketListings.length >= 2) {
    container.innerHTML = `<div class="empty-state"><div class="emoji">⚠️</div><div>Максимум 2 зверя на продаже</div></div>`;
    return;
  }
  let html = '<div class="scrollable">';
  player.animals.forEach(a => {
    html += `
      <div class="listing-card">
        <div class="listing-info">
          <span style="font-size:24px;">${a.emoji}</span>
          <div>
            <div style="font-weight:500;">${a.name}</div>
            <div style="font-size:12px;color:${getRarityColor(a.rarity)};">${RARITY_LABELS[a.rarity]}</div>
            <div style="font-size:11px;color:#ffd54f;">💰 ${a.hourlyIncome}/час</div>
          </div>
        </div>
        <button class="btn-small" style="background:#ffd54f;color:#000;" onclick="openSellModal('${a.id}')">Продать</button>
      </div>
    `;
  });
  html += '</div>';
  container.innerHTML = html;
}

function renderMyListingsTab(container) {
  if (player.marketListings.length === 0) {
    container.innerHTML = `<div class="empty-state"><div class="emoji">📭</div><div>Нет активных продаж</div></div>`;
    return;
  }
  let html = '<div class="scrollable">';
  player.marketListings.forEach(l => {
    html += `
      <div class="listing-card">
        <div class="listing-info">
          <span style="font-size:24px;">${l.animal.emoji}</span>
          <div>
            <div style="font-weight:500;">${l.animal.name}</div>
            <div style="font-size:12px;color:${getRarityColor(l.animal.rarity)};">${RARITY_LABELS[l.animal.rarity]}</div>
            <div class="listing-price">${l.price} 🪙</div>
          </div>
        </div>
        <button class="btn-small" style="background:#ef5350;" onclick="unlistFromMarket('${l.animalId}')">Снять</button>
      </div>
    `;
  });
  html += '</div>';
  container.innerHTML = html;
}

// ============================================
// === РЕЙТИНГ ===
// ============================================
async function loadLeaderboard() {
  const container = document.getElementById('leaderboardContent');
  try {
    const resp = await fetch(`${API_URL}/leaderboard`);
    const data = await resp.json();
    if (!data.success || data.leaderboard.length === 0) {
      container.innerHTML = `<div class="empty-state"><div class="emoji">🏆</div><div>Пока нет игроков</div></div>`;
      return;
    }
    let html = '';
    data.leaderboard.forEach((p, i) => {
      const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i+1}`;
      html += `
        <div class="leaderboard-item">
          <div><span class="leaderboard-rank">${medal}</span><span class="leaderboard-name">${p.username}</span></div>
          <div><span class="leaderboard-level">Ур. ${p.level}</span><span style="color:#888;font-size:12px;margin-left:8px;">⭐ ${p.experience}</span></div>
        </div>
      `;
    });
    container.innerHTML = html;
  } catch (e) {
    container.innerHTML = '<div class="empty-state">Ошибка загрузки</div>';
  }
}

// ============================================
// === НАВИГАЦИЯ ===
// ============================================
function switchPage(page) {
  document.querySelectorAll('.page').forEach(el => el.classList.remove('active'));
  document.getElementById(`page-${page}`).classList.add('active');
  document.querySelectorAll('.tab-btn').forEach(el => {
    el.classList.toggle('active', el.dataset.page === page);
  });
  if (page === 'market') switchMarketTab('buy');
  else if (page === 'leaderboard') loadLeaderboard();
}

// ============================================
// === МОДАЛЬНЫЕ ОКНА И УВЕДОМЛЕНИЯ ===
// ============================================
function showModal(title, content) {
  const modal = document.getElementById('modal');
  document.getElementById('modalContent').innerHTML = `<div class="modal-title">${title}</div>${content}`;
  modal.classList.add('active');
}
function closeModal() { document.getElementById('modal').classList.remove('active'); }
function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timeout);
  t._timeout = setTimeout(() => t.classList.remove('show'), 3000);
}

// ============================================
// === ИНИЦИАЛИЗАЦИЯ ===
// ============================================
document.addEventListener('DOMContentLoaded', async () => {
  console.log('🚀 Запуск игры...');
  await loadFromServer();
  document.querySelectorAll('.market-tab').forEach(el => {
    el.addEventListener('click', () => switchMarketTab(el.dataset.tab));
  });
  document.querySelectorAll('.tab-btn').forEach(el => {
    el.addEventListener('click', () => switchPage(el.dataset.page));
  });
  document.getElementById('modal').addEventListener('click', e => {
    if (e.target === e.currentTarget) closeModal();
  });
});
