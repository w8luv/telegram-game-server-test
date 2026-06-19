const express = require('express');
const mongoose = require('mongoose');
const { Telegraf } = require('telegraf');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 8080;

const BOT_TOKEN = process.env.BOT_TOKEN;
const MONGODB_URI = process.env.MONGODB_URI;
const WEBAPP_URL = process.env.WEBAPP_URL || 'https://telegram-game-server-production-b270.up.railway.app';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'changeme123';

if (!BOT_TOKEN || !MONGODB_URI) {
  console.error('❌ Ошибка: BOT_TOKEN или MONGODB_URI не заданы!');
  process.exit(1);
}

console.log('✅ BOT_TOKEN и MONGODB_URI загружены');
console.log('🔐 ADMIN_PASSWORD взят из переменной окружения:', !!process.env.ADMIN_PASSWORD, '| длина пароля:', ADMIN_PASSWORD.length);

app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

// =====================================================
// === ФУНКЦИЯ ПРОВЕРКИ ПОДПИСИ TELEGRAM ===
// =====================================================
function verifyTelegramInitData(initData, botToken) {
    try {
        const params = new URLSearchParams(initData);
        const hash = params.get('hash');
        if (!hash) return false;
        
        params.delete('hash');
        
        const sortedParams = [...params.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, value]) => `${key}=${value}`)
            .join('\n');
        
        const secret = crypto.createHmac('sha256', 'WebAppData')
            .update(botToken)
            .digest();
        const computedHash = crypto.createHmac('sha256', secret)
            .update(sortedParams)
            .digest('hex');
        
        return computedHash === hash;
    } catch (e) {
        console.error('Ошибка проверки подписи:', e);
        return false;
    }
}

// =====================================================
// === ПОДКЛЮЧЕНИЕ К БАЗЕ ===
// =====================================================
mongoose.connect(MONGODB_URI)
  .then(() => console.log('✅ База данных подключена'))
  .catch(err => console.error('❌ Ошибка базы:', err.message));

// =====================================================
// === МОДЕЛЬ ПОЛЬЗОВАТЕЛЯ ===
// =====================================================
const userSchema = new mongoose.Schema({
  telegramId: { type: String, unique: true, required: true },
  username: { type: String, default: 'Игрок' },
  level: { type: Number, default: 1 },
  experience: { type: Number, default: 0 },
  coins: { type: Number, default: 10000 },
  animals: [{
    id: { type: String, required: true },
    name: { type: String, required: true },
    rarity: { type: String, enum: ['common', 'uncommon', 'rare', 'epic'], required: true },
    emoji: { type: String, required: true },
    hourlyIncome: { type: Number, required: true },
    timestamp: { type: Date, default: Date.now }
  }],
  maxAnimals: { type: Number, default: 5 },
  paidSlots: { type: Number, default: 0 },
  marketListings: [{
    animalId: { type: String, required: true },
    price: { type: Number, required: true },
    animal: { type: Object, required: true },
    listedAt: { type: Date, default: Date.now }
  }],
  lastLogin: { type: Date, default: Date.now },
  lastIncomeCalc: { type: Date, default: Date.now },
  banned: { type: Boolean, default: false }
});

const User = mongoose.model('User', userSchema);

// =====================================================
// === ДАННЫЕ ===
// =====================================================
const ANIMALS_LIST = ['Утка', 'Кот', 'Собака', 'Кролик', 'Лиса', 'Панда'];
const ANIMALS_EMOJI = {
  'Утка': '🦆', 'Кот': '🐱', 'Собака': '🐶',
  'Кролик': '🐰', 'Лиса': '🦊', 'Панда': '🐼'
};
const RARITY_ORDER = ['common', 'uncommon', 'rare', 'epic'];
const RARITY_LABELS = {
  common: 'Обычный', uncommon: 'Необычный',
  rare: 'Редкий', epic: 'Эпический'
};
const RARITY_COLORS = {
  common: '#8e8e8e', uncommon: '#4caf50',
  rare: '#2196f3', epic: '#9c27b0'
};
const RARITY_INCOME = {
  common: 1, uncommon: 5,
  rare: 10, epic: 25
};

function getLevelExp(level) { return level * 15 + 20; }

function getRandomAnimal(rarity) {
  const name = ANIMALS_LIST[Math.floor(Math.random() * ANIMALS_LIST.length)];
  return {
    id: `${name}_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
    name: name,
    rarity: rarity,
    emoji: ANIMALS_EMOJI[name],
    hourlyIncome: RARITY_INCOME[rarity]
  };
}

function getRandomRarity(boxType) {
  if (boxType === 'common') {
    const rand = Math.random();
    if (rand < 0.6) return 'common';
    return 'uncommon';
  } else {
    const rand = Math.random();
    if (rand < 0.3) return 'common';
    if (rand < 0.7) return 'uncommon';
    return 'rare';
  }
}

function getNextRarity(rarity) {
  const index = RARITY_ORDER.indexOf(rarity);
  if (index < RARITY_ORDER.length - 1) {
    return RARITY_ORDER[index + 1];
  }
  return null;
}

function calculateHourlyIncome(animals) {
  let total = 0;
  animals.forEach(a => {
    total += RARITY_INCOME[a.rarity];
  });
  return total;
}

// Начисляет накопленный доход с момента последнего расчёта.
// Вызывается перед каждым save(), чтобы доход не терялся.
function accrueIncome(dbUser) {
  const now = new Date();
  const lastCalc = dbUser.lastIncomeCalc || dbUser.lastLogin || now;
  const elapsedHours = (now - lastCalc) / (1000 * 60 * 60);
  const hourlyIncome = calculateHourlyIncome(dbUser.animals);
  if (elapsedHours > 0 && hourlyIncome > 0) {
    const earned = elapsedHours * hourlyIncome;
    dbUser.coins += earned;
  }
  dbUser.lastIncomeCalc = now;
}

// Цена следующего платного слота.
// Первые 5 слотов бесплатные. 6-й = 100, дальше ×1.15, округление вверх до целого.
function getNextSlotPrice(paidSlots) {
  const price = 100 * Math.pow(1.15, paidSlots);
  return Math.round(price);
}

// =====================================================
// === API ===
// =====================================================

// ИНИЦИАЛИЗАЦИЯ
app.post('/api/init', async (req, res) => {
    try {
        const { initData } = req.body;
        
        if (!initData) {
            return res.status(400).json({ success: false, error: 'Нет данных от Telegram' });
        }
        
        console.log('🔍 Получен initData, проверяем подпись...');
        const isValid = verifyTelegramInitData(initData, BOT_TOKEN);
        
        if (!isValid) {
            console.log('❌ Неверная подпись!');
            return res.status(403).json({ success: false, error: 'Неверная подпись данных' });
        }
        
        // Парсим данные из initData
        const params = new URLSearchParams(initData);
        const userJson = params.get('user');
        if (!userJson) {
            return res.status(400).json({ success: false, error: 'Нет данных пользователя' });
        }
        
        const user = JSON.parse(userJson);
        const telegramId = user.id.toString();
        const username = user.username || user.first_name || 'Игрок';
        
        console.log('✅ Данные из Telegram:', telegramId, username);
        
        // Ищем или создаём пользователя
        let dbUser = await User.findOne({ telegramId });
        
        if (dbUser && dbUser.banned) {
            console.log('🚫 Заблокированный игрок пытался войти:', telegramId);
            return res.status(403).json({ success: false, error: 'Ваш аккаунт заблокирован. Доступ к игре ограничен.' });
        }
        
        if (!dbUser) {
            console.log('🆕 Создаём нового игрока:', telegramId);
            dbUser = new User({
                telegramId: telegramId,
                username: username,
                coins: 10000,
                animals: [],
                level: 1,
                experience: 0,
                maxAnimals: 5,
                paidSlots: 0,
                marketListings: [],
                lastIncomeCalc: new Date()
            });
            await dbUser.save();
        } else {
            // Обновляем имя, если изменилось
            if (username && dbUser.username !== username) {
                dbUser.username = username;
            }
            accrueIncome(dbUser);
            dbUser.lastLogin = new Date();
            await dbUser.save();
        }
        
        const response = {
            success: true,
            user: {
                username: dbUser.username,
                level: dbUser.level,
                experience: dbUser.experience,
                maxExperience: getLevelExp(dbUser.level),
                coins: Math.floor(dbUser.coins),
                hourlyIncome: calculateHourlyIncome(dbUser.animals),
                animals: dbUser.animals,
                maxAnimals: dbUser.maxAnimals,
                paidSlots: dbUser.paidSlots,
                nextSlotPrice: getNextSlotPrice(dbUser.paidSlots),
                marketListings: dbUser.marketListings || [],
                telegramId: dbUser.telegramId
            }
        };
        
        console.log('✅ Ответ для', telegramId, ':', dbUser.username, 'монет:', dbUser.coins);
        res.json(response);
        
    } catch (error) {
        console.error('❌ Init error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ТИХАЯ СИНХРОНИЗАЦИЯ ДОХОДА (вызывается периодически с клиента)
app.post('/api/sync', async (req, res) => {
    try {
        const { initData } = req.body;
        
        if (!initData) {
            return res.status(400).json({ success: false, error: 'Нет данных от Telegram' });
        }
        
        const isValid = verifyTelegramInitData(initData, BOT_TOKEN);
        if (!isValid) {
            return res.status(403).json({ success: false, error: 'Неверная подпись' });
        }
        
        const params = new URLSearchParams(initData);
        const userJson = params.get('user');
        if (!userJson) {
            return res.status(400).json({ success: false, error: 'Нет данных пользователя' });
        }
        const user = JSON.parse(userJson);
        const telegramId = user.id.toString();
        
        const dbUser = await User.findOne({ telegramId });
        if (!dbUser) {
            return res.status(404).json({ success: false, error: 'Пользователь не найден' });
        }
        
        if (dbUser.banned) {
            return res.status(403).json({ success: false, error: 'Ваш аккаунт заблокирован.' });
        }
        
        accrueIncome(dbUser);
        await dbUser.save();
        
        res.json({
            success: true,
            coins: Math.floor(dbUser.coins),
            hourlyIncome: calculateHourlyIncome(dbUser.animals)
        });
    } catch (error) {
        console.error('❌ Sync error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ОТКРЫТЬ КОРОБКУ
app.post('/api/open-box', async (req, res) => {
    try {
        const { initData, boxType } = req.body;
        
        if (!initData) {
            return res.status(400).json({ success: false, error: 'Нет данных от Telegram' });
        }
        
        const isValid = verifyTelegramInitData(initData, BOT_TOKEN);
        if (!isValid) {
            return res.status(403).json({ success: false, error: 'Неверная подпись' });
        }
        
        const params = new URLSearchParams(initData);
        const userJson = params.get('user');
        if (!userJson) {
            return res.status(400).json({ success: false, error: 'Нет данных пользователя' });
        }
        const user = JSON.parse(userJson);
        const telegramId = user.id.toString();
        
        const dbUser = await User.findOne({ telegramId });
        if (!dbUser) {
            return res.status(404).json({ success: false, error: 'Пользователь не найден' });
        }
        
        if (dbUser.banned) {
            return res.status(403).json({ success: false, error: 'Ваш аккаунт заблокирован.' });
        }
        
        accrueIncome(dbUser);
        
        const price = boxType === 'common' ? 1000 : 5000;
        if (dbUser.coins < price) {
            return res.json({ success: false, error: 'Недостаточно монет!' });
        }
        
        if (dbUser.animals.length >= dbUser.maxAnimals) {
            return res.json({ success: false, error: 'Инвентарь полон! Купите место.' });
        }
        
        const rarity = getRandomRarity(boxType);
        const animal = getRandomAnimal(rarity);
        const expGain = boxType === 'common' ? 5 : 20;
        
        dbUser.coins -= price;
        dbUser.experience += expGain;
        
        let leveledUp = false;
        while (dbUser.experience >= getLevelExp(dbUser.level)) {
            dbUser.experience -= getLevelExp(dbUser.level);
            dbUser.level += 1;
            leveledUp = true;
        }
        
        dbUser.animals.push(animal);
        await dbUser.save();
        
        res.json({
            success: true,
            animal: animal,
            coins: Math.floor(dbUser.coins),
            experience: dbUser.experience,
            level: dbUser.level,
            maxExperience: getLevelExp(dbUser.level),
            hourlyIncome: calculateHourlyIncome(dbUser.animals),
            leveledUp: leveledUp,
            animals: dbUser.animals
        });
    } catch (error) {
        console.error('❌ Open box error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// СКРЕЩИВАНИЕ
app.post('/api/breed', async (req, res) => {
    try {
        const { initData, animalId } = req.body;
        
        if (!initData) {
            return res.status(400).json({ success: false, error: 'Нет данных от Telegram' });
        }
        
        const isValid = verifyTelegramInitData(initData, BOT_TOKEN);
        if (!isValid) {
            return res.status(403).json({ success: false, error: 'Неверная подпись' });
        }
        
        const params = new URLSearchParams(initData);
        const userJson = params.get('user');
        if (!userJson) {
            return res.status(400).json({ success: false, error: 'Нет данных пользователя' });
        }
        const user = JSON.parse(userJson);
        const telegramId = user.id.toString();
        
        const dbUser = await User.findOne({ telegramId });
        if (!dbUser) {
            return res.status(404).json({ success: false, error: 'Пользователь не найден' });
        }
        
        if (dbUser.banned) {
            return res.status(403).json({ success: false, error: 'Ваш аккаунт заблокирован.' });
        }
        
        accrueIncome(dbUser);
        
        const animal = dbUser.animals.find(a => a.id === animalId);
        if (!animal) {
            return res.json({ success: false, error: 'Животное не найдено' });
        }
        
        const identical = dbUser.animals.filter(a =>
            a.name === animal.name &&
            a.rarity === animal.rarity
        );
        
        if (identical.length < 3) {
            return res.json({ success: false, error: 'Нужно 3 одинаковых зверя' });
        }
        
        const nextRarity = getNextRarity(animal.rarity);
        if (!nextRarity) {
            return res.json({ success: false, error: 'Эпических зверей нельзя скрещивать!' });
        }
        
        const success = Math.random() < 0.5;
        let resultAnimal = null;
        let expGain = 0;
        
        if (success) {
            const newAnimal = getRandomAnimal(nextRarity);
            const idsToRemove = identical.slice(0, 3).map(a => a.id);
            dbUser.animals = dbUser.animals.filter(a => !idsToRemove.includes(a.id));
            dbUser.animals.push(newAnimal);
            resultAnimal = newAnimal;
            
            if (nextRarity === 'uncommon') expGain = 10;
            else if (nextRarity === 'rare') expGain = 30;
            else if (nextRarity === 'epic') expGain = 50;
            
            dbUser.experience += expGain;
        } else {
            const idsToRemove = identical.slice(0, 2).map(a => a.id);
            dbUser.animals = dbUser.animals.filter(a => !idsToRemove.includes(a.id));
            resultAnimal = animal;
        }
        
        while (dbUser.experience >= getLevelExp(dbUser.level)) {
            dbUser.experience -= getLevelExp(dbUser.level);
            dbUser.level += 1;
        }
        
        await dbUser.save();
        
        res.json({
            success: true,
            successBreed: success,
            resultAnimal: resultAnimal,
            coins: Math.floor(dbUser.coins),
            experience: dbUser.experience,
            level: dbUser.level,
            maxExperience: getLevelExp(dbUser.level),
            hourlyIncome: calculateHourlyIncome(dbUser.animals),
            animals: dbUser.animals,
            expGain: expGain,
            nextRarity: nextRarity
        });
    } catch (error) {
        console.error('❌ Breed error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// КУПИТЬ МЕСТО
app.post('/api/buy-slot', async (req, res) => {
    try {
        const { initData } = req.body;
        
        if (!initData) {
            return res.status(400).json({ success: false, error: 'Нет данных от Telegram' });
        }
        
        const isValid = verifyTelegramInitData(initData, BOT_TOKEN);
        if (!isValid) {
            return res.status(403).json({ success: false, error: 'Неверная подпись' });
        }
        
        const params = new URLSearchParams(initData);
        const userJson = params.get('user');
        if (!userJson) {
            return res.status(400).json({ success: false, error: 'Нет данных пользователя' });
        }
        const user = JSON.parse(userJson);
        const telegramId = user.id.toString();
        
        const dbUser = await User.findOne({ telegramId });
        if (!dbUser) {
            return res.status(404).json({ success: false, error: 'Пользователь не найден' });
        }
        
        if (dbUser.banned) {
            return res.status(403).json({ success: false, error: 'Ваш аккаунт заблокирован.' });
        }
        
        accrueIncome(dbUser);
        
        const slotPrice = getNextSlotPrice(dbUser.paidSlots);
        
        if (dbUser.coins < slotPrice) {
            return res.json({ success: false, error: 'Недостаточно монет!' });
        }
        
        dbUser.coins -= slotPrice;
        dbUser.maxAnimals += 1;
        dbUser.paidSlots += 1;
        await dbUser.save();
        
        res.json({
            success: true,
            maxAnimals: dbUser.maxAnimals,
            paidSlots: dbUser.paidSlots,
            nextSlotPrice: getNextSlotPrice(dbUser.paidSlots),
            coins: Math.floor(dbUser.coins)
        });
    } catch (error) {
        console.error('❌ Buy slot error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// РЫНОК: ВЫСТАВИТЬ НА ПРОДАЖУ
app.post('/api/market/list', async (req, res) => {
    try {
        const { initData, animalId, price } = req.body;
        
        if (!initData) {
            return res.status(400).json({ success: false, error: 'Нет данных от Telegram' });
        }
        
        const isValid = verifyTelegramInitData(initData, BOT_TOKEN);
        if (!isValid) {
            return res.status(403).json({ success: false, error: 'Неверная подпись' });
        }
        
        const params = new URLSearchParams(initData);
        const userJson = params.get('user');
        if (!userJson) {
            return res.status(400).json({ success: false, error: 'Нет данных пользователя' });
        }
        const user = JSON.parse(userJson);
        const telegramId = user.id.toString();
        
        const dbUser = await User.findOne({ telegramId });
        if (!dbUser) {
            return res.status(404).json({ success: false, error: 'Пользователь не найден' });
        }
        
        if (dbUser.banned) {
            return res.status(403).json({ success: false, error: 'Ваш аккаунт заблокирован.' });
        }
        
        accrueIncome(dbUser);
        
        if ((dbUser.marketListings || []).length >= 2) {
            return res.json({ success: false, error: 'Максимум 2 зверя на продаже' });
        }
        
        const animalIndex = dbUser.animals.findIndex(a => a.id === animalId);
        if (animalIndex === -1) {
            return res.json({ success: false, error: 'Животное не найдено' });
        }
        
        if (!price || isNaN(price) || price < 1) {
            return res.json({ success: false, error: 'Некорректная цена' });
        }
        
        const animal = dbUser.animals[animalIndex];
        dbUser.animals.splice(animalIndex, 1);
        
        if (!dbUser.marketListings) dbUser.marketListings = [];
        dbUser.marketListings.push({
            animalId: animal.id,
            price: Math.floor(price),
            animal: animal
        });
        
        await dbUser.save();
        
        res.json({
            success: true,
            marketListings: dbUser.marketListings,
            animals: dbUser.animals,
            coins: Math.floor(dbUser.coins),
            hourlyIncome: calculateHourlyIncome(dbUser.animals)
        });
    } catch (error) {
        console.error('❌ Market list error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// РЫНОК: КУПИТЬ
app.post('/api/market/buy', async (req, res) => {
    try {
        const { initData, listingId, sellerId } = req.body;
        
        if (!initData) {
            return res.status(400).json({ success: false, error: 'Нет данных от Telegram' });
        }
        
        const isValid = verifyTelegramInitData(initData, BOT_TOKEN);
        if (!isValid) {
            return res.status(403).json({ success: false, error: 'Неверная подпись' });
        }
        
        const params = new URLSearchParams(initData);
        const userJson = params.get('user');
        if (!userJson) {
            return res.status(400).json({ success: false, error: 'Нет данных пользователя' });
        }
        const user = JSON.parse(userJson);
        const buyerId = user.id.toString();
        
        const buyer = await User.findOne({ telegramId: buyerId });
        const seller = await User.findOne({ telegramId: sellerId });
        
        if (!buyer || !seller) {
            return res.status(404).json({ success: false, error: 'Пользователь не найден' });
        }
        
        if (buyer.banned || seller.banned) {
            return res.status(403).json({ success: false, error: 'Ваш аккаунт заблокирован.' });
        }
        
        accrueIncome(buyer);
        accrueIncome(seller);
        
        const listingIndex = seller.marketListings.findIndex(l => l.animalId === listingId);
        if (listingIndex === -1) {
            return res.json({ success: false, error: 'Товар не найден' });
        }
        
        const listing = seller.marketListings[listingIndex];
        const price = listing.price;
        const commission = Math.floor(price * 0.1);
        const sellerEarns = price - commission;
        
        if (buyer.coins < price) {
            return res.json({ success: false, error: 'Недостаточно монет!' });
        }
        
        if (buyer.animals.length >= buyer.maxAnimals) {
            return res.json({ success: false, error: 'Инвентарь полон!' });
        }
        
        const animal = listing.animal;
        buyer.animals.push(animal);
        buyer.coins -= price;
        
        seller.coins += sellerEarns;
        seller.marketListings.splice(listingIndex, 1);
        
        await buyer.save();
        await seller.save();
        
        res.json({
            success: true,
            animal: animal,
            coins: Math.floor(buyer.coins),
            animals: buyer.animals,
            hourlyIncome: calculateHourlyIncome(buyer.animals)
        });
    } catch (error) {
        console.error('❌ Market buy error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// РЫНОК: СНЯТЬ С ПРОДАЖИ
app.post('/api/market/unlist', async (req, res) => {
    try {
        const { initData, listingId } = req.body;
        
        if (!initData) {
            return res.status(400).json({ success: false, error: 'Нет данных от Telegram' });
        }
        
        const isValid = verifyTelegramInitData(initData, BOT_TOKEN);
        if (!isValid) {
            return res.status(403).json({ success: false, error: 'Неверная подпись' });
        }
        
        const params = new URLSearchParams(initData);
        const userJson = params.get('user');
        if (!userJson) {
            return res.status(400).json({ success: false, error: 'Нет данных пользователя' });
        }
        const user = JSON.parse(userJson);
        const telegramId = user.id.toString();
        
        const dbUser = await User.findOne({ telegramId });
        if (!dbUser) {
            return res.status(404).json({ success: false, error: 'Пользователь не найден' });
        }
        
        if (dbUser.banned) {
            return res.status(403).json({ success: false, error: 'Ваш аккаунт заблокирован.' });
        }
        
        accrueIncome(dbUser);
        
        const listingIndex = dbUser.marketListings.findIndex(l => l.animalId === listingId);
        if (listingIndex === -1) {
            return res.json({ success: false, error: 'Товар не найден' });
        }
        
        if (dbUser.animals.length >= dbUser.maxAnimals) {
            return res.json({ success: false, error: 'Инвентарь полон! Освободите место.' });
        }
        
        const listing = dbUser.marketListings[listingIndex];
        dbUser.animals.push(listing.animal);
        dbUser.marketListings.splice(listingIndex, 1);
        
        await dbUser.save();
        
        res.json({
            success: true,
            animals: dbUser.animals,
            marketListings: dbUser.marketListings,
            coins: Math.floor(dbUser.coins),
            hourlyIncome: calculateHourlyIncome(dbUser.animals)
        });
    } catch (error) {
        console.error('❌ Market unlist error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ПОЛУЧИТЬ СПИСОК ТОВАРОВ
app.get('/api/market/listings', async (req, res) => {
    try {
        const allUsers = await User.find({});
        const allListings = [];
        
        allUsers.forEach(user => {
            if (user.marketListings && user.marketListings.length > 0) {
                user.marketListings.forEach(listing => {
                    allListings.push({
                        listingId: listing.animalId,
                        sellerId: user.telegramId,
                        sellerName: user.username,
                        animal: listing.animal,
                        price: listing.price
                    });
                });
            }
        });
        
        res.json({
            success: true,
            listings: allListings
        });
    } catch (error) {
        console.error('❌ Get listings error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// РЕЙТИНГ
app.get('/api/leaderboard', async (req, res) => {
    try {
        const users = await User.find({})
            .sort({ level: -1, experience: -1 })
            .limit(100)
            .select('username level experience');
        
        res.json({
            success: true,
            leaderboard: users
        });
    } catch (error) {
        console.error('❌ Leaderboard error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// =====================================================
// === АДМИН-ПАНЕЛЬ ===
// =====================================================

// Простая проверка пароля для админских запросов.
// Пароль передаётся в заголовке x-admin-password.
function requireAdmin(req, res, next) {
    const pass = req.headers['x-admin-password'];
    if (pass !== ADMIN_PASSWORD) {
        return res.status(401).json({ success: false, error: 'Неверный пароль' });
    }
    next();
}

// ВХОД В АДМИНКУ
app.post('/api/admin/login', (req, res) => {
    const { password } = req.body;
    if (password === ADMIN_PASSWORD) {
        res.json({ success: true });
    } else {
        res.status(401).json({ success: false, error: 'Неверный пароль' });
    }
});

// СПИСОК ВСЕХ ИГРОКОВ
app.get('/api/admin/users', requireAdmin, async (req, res) => {
    try {
        const users = await User.find({}).sort({ lastLogin: -1 });
        const list = users.map(u => ({
            telegramId: u.telegramId,
            username: u.username,
            level: u.level,
            coins: Math.floor(u.coins),
            animalsCount: u.animals.length,
            maxAnimals: u.maxAnimals,
            hourlyIncome: calculateHourlyIncome(u.animals),
            lastLogin: u.lastLogin,
            banned: u.banned
        }));
        res.json({ success: true, users: list });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// ДЕТАЛИ ОДНОГО ИГРОКА
app.get('/api/admin/users/:telegramId', requireAdmin, async (req, res) => {
    try {
        const dbUser = await User.findOne({ telegramId: req.params.telegramId });
        if (!dbUser) {
            return res.status(404).json({ success: false, error: 'Игрок не найден' });
        }
        accrueIncome(dbUser);
        await dbUser.save();
        res.json({
            success: true,
            user: {
                telegramId: dbUser.telegramId,
                username: dbUser.username,
                level: dbUser.level,
                experience: dbUser.experience,
                coins: Math.floor(dbUser.coins),
                animals: dbUser.animals,
                maxAnimals: dbUser.maxAnimals,
                paidSlots: dbUser.paidSlots,
                marketListings: dbUser.marketListings,
                hourlyIncome: calculateHourlyIncome(dbUser.animals),
                lastLogin: dbUser.lastLogin,
                banned: dbUser.banned
            }
        });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// ИЗМЕНИТЬ БАЛАНС ИГРОКА
app.post('/api/admin/users/:telegramId/balance', requireAdmin, async (req, res) => {
    try {
        const { coins } = req.body;
        if (coins === undefined || isNaN(coins) || coins < 0) {
            return res.status(400).json({ success: false, error: 'Некорректное значение баланса' });
        }
        const dbUser = await User.findOne({ telegramId: req.params.telegramId });
        if (!dbUser) {
            return res.status(404).json({ success: false, error: 'Игрок не найден' });
        }
        dbUser.coins = Math.floor(coins);
        dbUser.lastIncomeCalc = new Date();
        await dbUser.save();
        res.json({ success: true, coins: Math.floor(dbUser.coins) });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// ИЗМЕНИТЬ УРОВЕНЬ ИГРОКА
app.post('/api/admin/users/:telegramId/level', requireAdmin, async (req, res) => {
    try {
        const { level } = req.body;
        if (level === undefined || isNaN(level) || level < 1) {
            return res.status(400).json({ success: false, error: 'Некорректное значение уровня' });
        }
        const dbUser = await User.findOne({ telegramId: req.params.telegramId });
        if (!dbUser) {
            return res.status(404).json({ success: false, error: 'Игрок не найден' });
        }
        dbUser.level = Math.floor(level);
        dbUser.experience = 0;
        await dbUser.save();
        res.json({ success: true, level: dbUser.level });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// ЗАБАНИТЬ / РАЗБАНИТЬ ИГРОКА
app.post('/api/admin/users/:telegramId/ban', requireAdmin, async (req, res) => {
    try {
        const { banned } = req.body;
        const dbUser = await User.findOne({ telegramId: req.params.telegramId });
        if (!dbUser) {
            return res.status(404).json({ success: false, error: 'Игрок не найден' });
        }
        dbUser.banned = !!banned;
        await dbUser.save();
        res.json({ success: true, banned: dbUser.banned });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// ДОБАВИТЬ ЖИВОТНОЕ ИГРОКУ
app.post('/api/admin/users/:telegramId/add-animal', requireAdmin, async (req, res) => {
    try {
        const { name, rarity } = req.body;
        if (!ANIMALS_LIST.includes(name) || !RARITY_ORDER.includes(rarity)) {
            return res.status(400).json({ success: false, error: 'Некорректное животное или редкость' });
        }
        const dbUser = await User.findOne({ telegramId: req.params.telegramId });
        if (!dbUser) {
            return res.status(404).json({ success: false, error: 'Игрок не найден' });
        }
        const animal = {
            id: `${name}_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
            name: name,
            rarity: rarity,
            emoji: ANIMALS_EMOJI[name],
            hourlyIncome: RARITY_INCOME[rarity]
        };
        dbUser.animals.push(animal);
        await dbUser.save();
        res.json({ success: true, animals: dbUser.animals });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// УДАЛИТЬ ЖИВОТНОЕ У ИГРОКА
app.post('/api/admin/users/:telegramId/remove-animal', requireAdmin, async (req, res) => {
    try {
        const { animalId } = req.body;
        const dbUser = await User.findOne({ telegramId: req.params.telegramId });
        if (!dbUser) {
            return res.status(404).json({ success: false, error: 'Игрок не найден' });
        }
        dbUser.animals = dbUser.animals.filter(a => a.id !== animalId);
        await dbUser.save();
        res.json({ success: true, animals: dbUser.animals });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// УДАЛИТЬ ИГРОКА ПОЛНОСТЬЮ
app.delete('/api/admin/users/:telegramId', requireAdmin, async (req, res) => {
    try {
        await User.deleteOne({ telegramId: req.params.telegramId });
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// =====================================================
// === ТЕЛЕГРАМ БОТ ===
// =====================================================
const bot = new Telegraf(BOT_TOKEN);

bot.start((ctx) => {
    ctx.reply('🐾 Добро пожаловать в ЗооБокс!\n\nОткрывай коробки, собирай зверей и зарабатывай монеты!', {
        reply_markup: {
            inline_keyboard: [
                [{ text: '🎮 Открыть игру', web_app: { url: WEBAPP_URL } }]
            ]
        }
    });
});

bot.launch().then(() => {
    console.log('✅ Телеграм бот запущен');
});

// =====================================================
// === ОТДАЧА HTML ===
// =====================================================
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'admin.html'));
});

// =====================================================
// === ЗАПУСК ===
// =====================================================
app.listen(PORT, '0.0.0.0', () => {
    console.log(`✅ Сервер запущен на порту ${PORT}`);
    console.log(`🌐 URL: ${WEBAPP_URL}`);
});

process.on('SIGINT', () => {
    bot.stop('SIGINT');
    process.exit();
});
