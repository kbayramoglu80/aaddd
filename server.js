require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const multer = require('multer');
const session = require('express-session');
const path = require('path');
const News = require('./models/News');
const Source = require('./models/Source');
const Ad = require('./models/Ad');
const { scrapeAndSave, scrapeAll, previewSource } = require('./scraper');

const fs = require('fs');
const uploadsDir = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

const app = express();
const PORT = process.env.PORT || 8080;
const ADMIN_PATH = process.env.ADMIN_PATH || 'yonetim59x';
const ADMIN_PASS = process.env.ADMIN_PASS || 'X9k#Hb59!qTr@2026zW';

// --- Middleware ---
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(session({
  secret: process.env.SESSION_SECRET || 's3cr3t_default_key',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 3 * 60 * 60 * 1000 }
}));

// Auth middleware
function requireAuth(req, res, next) {
  if (req.session && req.session.isAdmin) return next();
  res.redirect('/' + ADMIN_PATH + '/giris');
}

function normalizeAdSize(value, fallback, min, max) {
  const parsed = parseInt(value, 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function parseAdDate(value, endOfDay = false) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  if (endOfDay) {
    date.setHours(23, 59, 59, 999);
  } else {
    date.setHours(0, 0, 0, 0);
  }
  return date;
}

function normalizeInt(value, fallback, min, max) {
  const parsed = parseInt(value, 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

async function getSideAds(pageKey = 'all') {
  const now = new Date();
  const activeDateFilter = {
    active: true,
    $or: [{ media: { $exists: true, $ne: '' } }, { image: { $exists: true, $ne: '' } }],
    pageTarget: { $in: ['all', pageKey] },
    $and: [
      { $or: [{ startDate: null }, { startDate: { $lte: now } }] },
      { $or: [{ endDate: null }, { endDate: { $gte: now } }] }
    ]
  };

  const [leftAds, rightAds, topAds, bottomAds, customAds] = await Promise.all([
    Ad.find({ ...activeDateFilter, position: 'left' }).sort({ createdAt: -1 }),
    Ad.find({ ...activeDateFilter, position: 'right' }).sort({ createdAt: -1 }),
    Ad.find({ ...activeDateFilter, position: 'top' }).sort({ createdAt: -1 }),
    Ad.find({ ...activeDateFilter, position: 'bottom' }).sort({ createdAt: -1 }),
    Ad.find({ ...activeDateFilter, position: 'custom' }).sort({ createdAt: -1 })
  ]);
  return { leftAds, rightAds, topAds, bottomAds, customAds };
}

// --- Multer (image upload) ---
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, path.join(__dirname, 'public', 'uploads')),
  filename: (req, file, cb) => {
    const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, unique + path.extname(file.originalname));
  }
});
const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    const allowed = /jpeg|jpg|png|gif|webp/;
    const ext = allowed.test(path.extname(file.originalname).toLowerCase());
    const mime = allowed.test(file.mimetype);
    cb(null, ext && mime);
  },
  limits: { fileSize: 5 * 1024 * 1024 }
});

const adUpload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    const allowedExt = ['.jpeg', '.jpg', '.png', '.gif', '.webp', '.mp4'];
    const ext = path.extname(file.originalname).toLowerCase();
    const mime = file.mimetype.toLowerCase();
    const isAllowedImage = mime.startsWith('image/');
    const isAllowedVideo = mime === 'video/mp4';
    cb(null, allowedExt.includes(ext) && (isAllowedImage || isAllowedVideo));
  },
  limits: { fileSize: 30 * 1024 * 1024 }
});

// --- MongoDB connection ---
mongoose.connect(process.env.MONGODB_URI)
  .then(() => {
    console.log('MongoDB bağlantısı başarılı');
    seedDefaultSources();
  })
  .catch(err => console.error('MongoDB bağlantı hatası:', err));

async function seedDefaultSources() {
  try {
    const count = await Source.countDocuments();
    if (count > 0) return;
    console.log('Varsayılan haber kaynakları ekleniyor...');
    const defaults = [
      {
        name: 'Çerkezköy Bakış',
        url: 'https://www.cerkezkoybakis.com',
        baseUrl: 'https://www.cerkezkoybakis.com',
        category: 'Gündem',
        selectors: {
          articleList: '.post-listing .post-box-title a, .all-posts-widget .post-box-title a',
          title: 'a',
          description: '',
          image: 'img',
          link: 'a',
          category: '.post-cat-wrap a'
        },
        active: true
      },
      {
        name: 'Ergene Haber',
        url: 'https://www.ergenehaber.com',
        baseUrl: 'https://www.ergenehaber.com',
        category: 'Gündem',
        selectors: {
          articleList: 'article.post, .post-item, .listing-item',
          title: 'h2 a, .post-title a, .title a',
          description: '.post-excerpt p, .excerpt, .post-summary',
          image: 'img',
          link: 'h2 a, .post-title a, .title a',
          category: '.post-cat-wrap a, .category a, .term-badge a'
        },
        active: true
      },
      {
        name: 'Devrim Gazetesi',
        url: 'https://www.devrimgazetesi.com.tr',
        baseUrl: 'https://www.devrimgazetesi.com.tr',
        category: 'Gündem',
        selectors: {
          articleList: '.td_module_10, .td-module-thumb, .td_module_6',
          title: 'h3 a, .entry-title a',
          description: '.td-excerpt, .td-post-text-excerpt',
          image: 'img',
          link: 'h3 a, .entry-title a',
          category: '.td-post-category'
        },
        active: true
      }
    ];
    await Source.insertMany(defaults);
    console.log('3 varsayılan kaynak eklendi.');
  } catch (err) {
    console.error('Kaynak seed hatası:', err.message);
  }
}

// ==========================================
//  PAGE ROUTES
// ==========================================

// Ana sayfa
app.get('/', async (req, res) => {
  try {
    const empty = { heroNews: [], sonDakika: [], gundem: [], ekonomi: [], spor: [], siyaset: [], yasam: [],
      sonDakikaCount: 0, gundemCount: 0, ekonomiCount: 0, sporCount: 0, siyasetCount: 0, yasamCount: 0, leftAds: [], rightAds: [], topAds: [], bottomAds: [], customAds: [] };

    if (mongoose.connection.readyState !== 1) {
      return res.render('index', empty);
    }

    const heroNews = await News.find({ placement: { $in: ['hero', 'both'] } }).sort({ createdAt: -1 }).limit(10);
    const sonDakika = await News.find({ category: 'Son Dakika', placement: { $in: ['homepage', 'both'] } }).sort({ createdAt: -1 }).limit(4);
    const gundem = await News.find({ category: 'Gündem', placement: { $in: ['homepage', 'both'] } }).sort({ createdAt: -1 }).limit(4);
    const ekonomi = await News.find({ category: 'Ekonomi', placement: { $in: ['homepage', 'both'] } }).sort({ createdAt: -1 }).limit(4);
    const spor = await News.find({ category: 'Spor', placement: { $in: ['homepage', 'both'] } }).sort({ createdAt: -1 }).limit(4);
    const siyaset = await News.find({ category: 'Siyaset', placement: { $in: ['homepage', 'both'] } }).sort({ createdAt: -1 }).limit(4);
    const yasam = await News.find({ category: 'Yaşam', placement: { $in: ['homepage', 'both'] } }).sort({ createdAt: -1 }).limit(4);

    const sonDakikaCount = await News.countDocuments({ category: 'Son Dakika' });
    const gundemCount = await News.countDocuments({ category: 'Gündem' });
    const ekonomiCount = await News.countDocuments({ category: 'Ekonomi' });
    const sporCount = await News.countDocuments({ category: 'Spor' });
    const siyasetCount = await News.countDocuments({ category: 'Siyaset' });
    const yasamCount = await News.countDocuments({ category: 'Yaşam' });
    const { leftAds, rightAds, topAds, bottomAds, customAds } = await getSideAds('home');

    res.render('index', {
      heroNews, sonDakika, gundem, ekonomi, spor, siyaset, yasam,
      sonDakikaCount, gundemCount, ekonomiCount, sporCount, siyasetCount, yasamCount,
      leftAds, rightAds, topAds, bottomAds, customAds
    });
  } catch (err) {
    console.error('Ana sayfa hatası:', err.message);
    const empty = { heroNews: [], sonDakika: [], gundem: [], ekonomi: [], spor: [], siyaset: [], yasam: [],
      sonDakikaCount: 0, gundemCount: 0, ekonomiCount: 0, sporCount: 0, siyasetCount: 0, yasamCount: 0, leftAds: [], rightAds: [], topAds: [], bottomAds: [], customAds: [] };
    res.render('index', empty);
  }
});

// Künye sayfası
app.get('/kunye', async (req, res) => {
  try {
    const { leftAds, rightAds, topAds, bottomAds, customAds } = await getSideAds('kunye');
    res.render('kunye', { leftAds, rightAds, topAds, bottomAds, customAds });
  } catch (err) {
    console.error(err);
    res.render('kunye', { leftAds: [], rightAds: [], topAds: [], bottomAds: [], customAds: [] });
  }
});

// Kategori sayfası
app.get('/kategori/:slug', async (req, res) => {
  try {
    const slugMap = {
      'son-dakika': 'Son Dakika',
      'gundem': 'Gündem',
      'ekonomi': 'Ekonomi',
      'spor': 'Spor',
      'siyaset': 'Siyaset',
      'yasam': 'Yaşam',
      'saglik': 'Sağlık'
    };
    const category = slugMap[req.params.slug];
    if (!category) return res.status(404).send('Kategori bulunamadı');

    const page = parseInt(req.query.page) || 1;
    const limit = 12;
    const skip = (page - 1) * limit;

    const total = await News.countDocuments({ category });
    const news = await News.find({ category }).sort({ createdAt: -1 }).skip(skip).limit(limit);
    const totalPages = Math.ceil(total / limit);
    const { leftAds, rightAds, topAds, bottomAds, customAds } = await getSideAds('category');

    res.render('category', { news, category, slug: req.params.slug, page, totalPages, total, leftAds, rightAds, topAds, bottomAds, customAds });
  } catch (err) {
    console.error(err);
    res.status(500).send('Sunucu hatası');
  }
});

// Haber detay sayfası
app.get('/haber/:id', async (req, res) => {
  try {
    const news = await News.findById(req.params.id);
    if (!news) return res.status(404).send('Haber bulunamadı');

    // Aynı kategoriden diğer haberler (mevcut haber hariç)
    const related = await News.find({ category: news.category, _id: { $ne: news._id } })
      .sort({ createdAt: -1 }).limit(4);

    // Önceki ve sonraki haber
    const prev = await News.findOne({ createdAt: { $lt: news.createdAt } }).sort({ createdAt: -1 });
    const next = await News.findOne({ createdAt: { $gt: news.createdAt } }).sort({ createdAt: 1 });
    const { leftAds, rightAds, topAds, bottomAds, customAds } = await getSideAds('detail');

    res.render('detail', { news, related, prev, next, leftAds, rightAds, topAds, bottomAds, customAds });
  } catch (err) {
    console.error(err);
    res.status(500).send('Sunucu hatası');
  }
});

// Admin login sayfası
app.get('/' + ADMIN_PATH + '/giris', (req, res) => {
  if (req.session && req.session.isAdmin) return res.redirect('/' + ADMIN_PATH);
  res.render('login', { error: req.query.error || '', adminPath: ADMIN_PATH });
});

app.post('/' + ADMIN_PATH + '/giris', (req, res) => {
  if (req.body.password === ADMIN_PASS) {
    req.session.isAdmin = true;
    return res.redirect('/' + ADMIN_PATH);
  }
  res.redirect('/' + ADMIN_PATH + '/giris?error=1');
});

app.get('/' + ADMIN_PATH + '/cikis', (req, res) => {
  req.session.destroy();
  res.redirect('/');
});

// Admin paneli (korumalı)
app.get('/' + ADMIN_PATH, requireAuth, async (req, res) => {
  try {
    const category = req.query.category || '';
    const filter = category ? { category } : {};
    const news = await News.find(filter).sort({ createdAt: -1 });
    const editId = req.query.edit || null;
    let editNews = null;
    if (editId) {
      editNews = await News.findById(editId);
    }
    res.render('admin', { news, editNews, category, categories: ['Son Dakika', 'Gündem', 'Ekonomi', 'Spor', 'Siyaset', 'Yaşam', 'Sağlık'], adminPath: ADMIN_PATH });
  } catch (err) {
    console.error(err);
    res.status(500).send('Sunucu hatası');
  }
});

// Reklam yönetim sayfası (korumalı)
app.get('/' + ADMIN_PATH + '/ads', requireAuth, async (req, res) => {
  try {
    const ads = await Ad.find().sort({ createdAt: -1 });
    const editId = req.query.edit || null;
    let editAd = null;
    if (editId) {
      editAd = await Ad.findById(editId);
    }
    res.render('ads', { ads, editAd, adminPath: ADMIN_PATH });
  } catch (err) {
    console.error(err);
    res.status(500).send('Sunucu hatası');
  }
});

// ==========================================
//  API ROUTES
// ==========================================

// Create news (korumalı)
app.post('/api/news', requireAuth, upload.single('image'), async (req, res) => {
  try {
    const data = {
      title: req.body.title,
      description: req.body.description,
      content: req.body.content || '',
      category: req.body.category,
      featured: req.body.placement === 'hero' || req.body.placement === 'both',
      placement: req.body.placement || 'none',
      image: req.file ? '/uploads/' + req.file.filename : (req.body.existingImage || '')
    };
    await News.create(data);
    res.redirect('/' + ADMIN_PATH);
  } catch (err) {
    console.error(err);
    res.redirect('/' + ADMIN_PATH + '?error=1');
  }
});

// Delete ALL news (korumalı) - must be before /:id routes
app.post('/api/news/delete-all', requireAuth, async (req, res) => {
  try {
    await News.deleteMany({});
    res.redirect('/' + ADMIN_PATH);
  } catch (err) {
    console.error(err);
    res.redirect('/' + ADMIN_PATH + '?error=1');
  }
});

// Update news (korumalı)
app.post('/api/news/:id', requireAuth, upload.single('image'), async (req, res) => {
  try {
    const data = {
      title: req.body.title,
      description: req.body.description,
      content: req.body.content || '',
      category: req.body.category,
      featured: req.body.placement === 'hero' || req.body.placement === 'both',
      placement: req.body.placement || 'none'
    };
    if (req.file) {
      data.image = '/uploads/' + req.file.filename;
    }
    await News.findByIdAndUpdate(req.params.id, data);
    res.redirect('/' + ADMIN_PATH);
  } catch (err) {
    console.error(err);
    res.redirect('/' + ADMIN_PATH + '?error=1');
  }
});

// Delete news (korumalı)
app.post('/api/news/:id/delete', requireAuth, async (req, res) => {
  try {
    await News.findByIdAndDelete(req.params.id);
    res.redirect('/' + ADMIN_PATH);
  } catch (err) {
    console.error(err);
    res.redirect('/' + ADMIN_PATH + '?error=1');
  }
});

// Create ad (korumalı)
app.post('/api/ads', requireAuth, adUpload.single('media'), async (req, res) => {
  try {
    const media = req.file ? '/uploads/' + req.file.filename : '';
    if (!media) return res.redirect('/' + ADMIN_PATH + '/ads?error=1');
    const requestedType = req.body.mediaType === 'video' ? 'video' : 'image';
    const mediaType = req.file
      ? (req.file.mimetype === 'video/mp4' ? 'video' : 'image')
      : requestedType;

    await Ad.create({
      name: req.body.name,
      media,
      mediaType,
      link: req.body.link || '#',
      position: ['left', 'right', 'top', 'bottom', 'custom'].includes(req.body.position) ? req.body.position : 'left',
      pageTarget: ['all', 'home', 'category', 'detail', 'kunye'].includes(req.body.pageTarget) ? req.body.pageTarget : 'all',
      width: normalizeAdSize(req.body.width, 160, 80, 500),
      height: normalizeAdSize(req.body.height, 600, 100, 1200),
      startDate: parseAdDate(req.body.startDate, false),
      endDate: parseAdDate(req.body.endDate, true),
      customStyles: req.body.customStyles || '',
      customTop: normalizeInt(req.body.customTop, 180, 0, 5000),
      customLeft: normalizeInt(req.body.customLeft, 12, 0, 5000),
      customZIndex: normalizeInt(req.body.customZIndex, 60, 1, 9999),
      rotateSeconds: normalizeInt(req.body.rotateSeconds, 7, 1, 120),
      active: req.body.active === 'on'
    });

    res.redirect('/' + ADMIN_PATH + '/ads');
  } catch (err) {
    console.error(err);
    res.redirect('/' + ADMIN_PATH + '/ads?error=1');
  }
});

// Update ad (korumalı)
app.post('/api/ads/:id', requireAuth, adUpload.single('media'), async (req, res) => {
  try {
    const requestedType = req.body.mediaType === 'video' ? 'video' : 'image';
    const data = {
      name: req.body.name,
      link: req.body.link || '#',
      position: ['left', 'right', 'top', 'bottom', 'custom'].includes(req.body.position) ? req.body.position : 'left',
      pageTarget: ['all', 'home', 'category', 'detail', 'kunye'].includes(req.body.pageTarget) ? req.body.pageTarget : 'all',
      width: normalizeAdSize(req.body.width, 160, 80, 500),
      height: normalizeAdSize(req.body.height, 600, 100, 1200),
      startDate: parseAdDate(req.body.startDate, false),
      endDate: parseAdDate(req.body.endDate, true),
      customStyles: req.body.customStyles || '',
      customTop: normalizeInt(req.body.customTop, 180, 0, 5000),
      customLeft: normalizeInt(req.body.customLeft, 12, 0, 5000),
      customZIndex: normalizeInt(req.body.customZIndex, 60, 1, 9999),
      rotateSeconds: normalizeInt(req.body.rotateSeconds, 7, 1, 120),
      active: req.body.active === 'on'
    };

    if (req.file) {
      data.media = '/uploads/' + req.file.filename;
      data.mediaType = req.file.mimetype === 'video/mp4' ? 'video' : 'image';
    } else if (req.body.existingMedia) {
      data.media = req.body.existingMedia;
      data.mediaType = requestedType || (req.body.existingMediaType === 'video' ? 'video' : 'image');
    }

    await Ad.findByIdAndUpdate(req.params.id, data);
    res.redirect('/' + ADMIN_PATH + '/ads');
  } catch (err) {
    console.error(err);
    res.redirect('/' + ADMIN_PATH + '/ads?error=1');
  }
});

// Toggle ad active/inactive (korumalı)
app.post('/api/ads/:id/toggle', requireAuth, async (req, res) => {
  try {
    const ad = await Ad.findById(req.params.id);
    if (ad) {
      ad.active = !ad.active;
      await ad.save();
    }
    res.redirect('/' + ADMIN_PATH + '/ads');
  } catch (err) {
    console.error(err);
    res.redirect('/' + ADMIN_PATH + '/ads?error=1');
  }
});

// Delete ad (korumalı)
app.post('/api/ads/:id/delete', requireAuth, async (req, res) => {
  try {
    await Ad.findByIdAndDelete(req.params.id);
    res.redirect('/' + ADMIN_PATH + '/ads');
  } catch (err) {
    console.error(err);
    res.redirect('/' + ADMIN_PATH + '/ads?error=1');
  }
});

// ==========================================
//  SCRAPER ROUTES
// ==========================================

// Scraper admin page
app.get('/' + ADMIN_PATH + '/scraper', requireAuth, async (req, res) => {
  try {
    const sources = await Source.find().sort({ createdAt: -1 });
    const editId = req.query.edit || null;
    let editSource = null;
    if (editId) {
      editSource = await Source.findById(editId);
    }
    res.render('scraper', {
      sources,
      editSource,
      categories: ['Son Dakika', 'Gündem', 'Ekonomi', 'Spor', 'Siyaset', 'Yaşam', 'Sağlık'],
      adminPath: ADMIN_PATH
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Sunucu hatası');
  }
});

// Create source
app.post('/api/sources', requireAuth, async (req, res) => {
  try {
    await Source.create({
      name: req.body.name,
      url: req.body.url,
      baseUrl: req.body.baseUrl || '',
      category: req.body.category,
      selectors: {
        articleList: req.body.articleList,
        title: req.body.title,
        description: req.body.description || '',
        image: req.body.image || '',
        link: req.body.link,
        category: req.body.categorySelector || ''
      }
    });
    res.redirect('/' + ADMIN_PATH + '/scraper');
  } catch (err) {
    console.error(err);
    res.redirect('/' + ADMIN_PATH + '/scraper?error=1');
  }
});

// Update source
app.post('/api/sources/:id', requireAuth, async (req, res) => {
  try {
    await Source.findByIdAndUpdate(req.params.id, {
      name: req.body.name,
      url: req.body.url,
      baseUrl: req.body.baseUrl || '',
      category: req.body.category,
      selectors: {
        articleList: req.body.articleList,
        title: req.body.title,
        description: req.body.description || '',
        image: req.body.image || '',
        link: req.body.link,
        category: req.body.categorySelector || ''
      }
    });
    res.redirect('/' + ADMIN_PATH + '/scraper');
  } catch (err) {
    console.error(err);
    res.redirect('/' + ADMIN_PATH + '/scraper?error=1');
  }
});

// Toggle source active/inactive
app.post('/api/sources/:id/toggle', requireAuth, async (req, res) => {
  try {
    const source = await Source.findById(req.params.id);
    if (source) {
      source.active = !source.active;
      await source.save();
    }
    res.redirect('/' + ADMIN_PATH + '/scraper');
  } catch (err) {
    console.error(err);
    res.redirect('/' + ADMIN_PATH + '/scraper?error=1');
  }
});

// Delete source
app.post('/api/sources/:id/delete', requireAuth, async (req, res) => {
  try {
    await Source.findByIdAndDelete(req.params.id);
    res.redirect('/' + ADMIN_PATH + '/scraper');
  } catch (err) {
    console.error(err);
    res.redirect('/' + ADMIN_PATH + '/scraper?error=1');
  }
});

// Scrape single source - preview only (AJAX)
app.post('/api/sources/:id/scrape', requireAuth, async (req, res) => {
  try {
    const result = await scrapeAndSave(req.params.id);
    res.json(result);
  } catch (err) {
    res.json({ error: err.message });
  }
});

// Scrape all active sources (AJAX)
app.post('/api/sources/scrape-all', requireAuth, async (req, res) => {
  try {
    const results = await scrapeAll();
    res.json({ results });
  } catch (err) {
    res.json({ error: err.message });
  }
});

// Save selected articles from a source (AJAX)
app.post('/api/sources/:id/save-selected', requireAuth, async (req, res) => {
  try {
    const source = await Source.findById(req.params.id);
    if (!source) return res.json({ error: 'Kaynak bulunamadı' });

    const articles = req.body.articles || [];
    let savedCount = 0;

    for (const article of articles) {
      const exists = await News.findOne({ title: article.title });
      if (exists) continue;

      await News.create({
        title: article.title,
        description: article.description || article.title,
        content: article.link ? `<p>Kaynak: <a href="${article.link}" target="_blank">${source.name}</a></p>` : '',
        category: article.category || 'Gündem',
        image: article.image || '',
        publishedAt: article.publishedAt ? new Date(article.publishedAt) : null,
        placement: 'none',
        featured: false
      });
      savedCount++;
    }

    await Source.findByIdAndUpdate(req.params.id, {
      lastScrapedAt: new Date(),
      lastScrapedCount: savedCount
    });

    res.json({ saved: savedCount, total: articles.length, source: source.name });
  } catch (err) {
    res.json({ error: err.message });
  }
});

// Preview source (AJAX)
app.get('/api/sources/:id/preview', requireAuth, async (req, res) => {
  try {
    const source = await Source.findById(req.params.id);
    if (!source) return res.json({ error: 'Kaynak bulunamadı' });
    const articles = await previewSource(source);
    res.json({ articles });
  } catch (err) {
    res.json({ error: err.message });
  }
});

// JSON API - all news
app.get('/api/news', async (req, res) => {
  try {
    const category = req.query.category || '';
    const filter = category ? { category } : {};
    const news = await News.find(filter).sort({ createdAt: -1 });
    res.json(news);
  } catch (err) {
    res.status(500).json({ error: 'Sunucu hatası' });
  }
});

// --- Start server ---
app.listen(PORT, () => {
  console.log(`Sunucu çalışıyor: http://localhost:${PORT}`);
  console.log(`Admin paneli: http://localhost:${PORT}/${ADMIN_PATH}`);
});
