require('dotenv').config();
const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { OAuth2Client } = require('google-auth-library');

const app = express();
const upload = multer({ storage: multer.memoryStorage() });
const KEY = process.env.GEMINI_API_KEY;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);
const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Student storage (a simple file, no database needed) ----------
const FILE = path.join(__dirname, 'registrations.json');
const STANDARDS = [
  'Class 1', 'Class 2', 'Class 3', 'Class 4', 'Class 5', 'Class 6',
  'Class 7', 'Class 8', 'Class 9', 'Class 10', 'Class 11', 'Class 12', 'College',
];

function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return []; }
}
function save(list) {
  fs.writeFileSync(FILE, JSON.stringify(list, null, 2));
}
// Change one student's record and save it
function update(id, change) {
  const list = load();
  const s = list.find((x) => x.id === id);
  if (s) { change(s); save(list); }
}
const clean = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);

// Only students who signed in with a verified Google account get through
function requireStudent(req, res, next) {
  const id = req.get('x-student-id');
  const student = load().find((s) => s.id === id);
  if (!student || !student.googleId) return res.status(401).json({ error: 'Please sign in with Google first.' });
  req.student = student;
  next();
}
const needsProfile = (s) => !s.standard || !s.school;

app.use(express.static('public'));

// The website asks for the Google Client ID here (it is public, not a secret)
app.get('/config', (req, res) => {
  res.json({ googleClientId: GOOGLE_CLIENT_ID || '' });
});

// Sign in with Google: Google proves the email is real, then we find or create the student
app.post('/auth/google', express.json(), async (req, res) => {
  if (!GOOGLE_CLIENT_ID) return res.status(500).json({ error: 'Google sign-in is not set up yet.' });
  try {
    const ticket = await googleClient.verifyIdToken({
      idToken: String(req.body.credential || ''),
      audience: GOOGLE_CLIENT_ID,
    });
    const p = ticket.getPayload();
    if (!p || !p.email || !p.email_verified) {
      return res.status(401).json({ error: 'Your Google email is not verified.' });
    }
    const email = p.email.toLowerCase();
    const name = clean(p.name || email.split('@')[0], 60);
    const now = new Date().toISOString();
    const list = load();
    // Same Google account or same email = same student (works on any phone or computer)
    let student = list.find((s) => s.googleId === p.sub) || list.find((s) => s.email === email);
    if (student) {
      Object.assign(student, { googleId: p.sub, email, name, lastSeen: now });
    } else {
      student = {
        id: crypto.randomUUID(), googleId: p.sub, name, email,
        standard: '', school: '', registered: now, lastSeen: now, notesCount: 0,
      };
      list.push(student);
    }
    save(list);
    console.log(`Sign-in: ${name}, ${email}`);
    res.json({ id: student.id, name: student.name, needsProfile: needsProfile(student) });
  } catch (err) {
    console.error('Google sign-in failed:', err.message);
    res.status(401).json({ error: 'Google sign-in failed. Please try again.' });
  }
});

// Save the student's standard and school (asked once, after the first sign-in)
app.post('/profile', express.json(), requireStudent, (req, res) => {
  const school = clean(req.body.school, 100);
  const standard = String(req.body.standard || '');
  if (school.length < 2 || !STANDARDS.includes(standard)) {
    return res.status(400).json({ error: 'Please choose your standard and enter your school.' });
  }
  update(req.student.id, (s) => Object.assign(s, { standard, school }));
  console.log(`Profile: ${req.student.name}, ${standard}, ${school}`);
  res.json({ ok: true });
});

// Check that a saved sign-in is still valid
app.get('/me', requireStudent, (req, res) => {
  const s = req.student;
  res.json({ name: s.name, standard: s.standard, school: s.school, needsProfile: needsProfile(s), hasReviewed: !!s.rating });
});

// Star rating (1 to 5) and an optional written review, saved with the student
app.post('/review', express.json(), requireStudent, (req, res) => {
  const rating = Number(req.body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ error: 'Please choose 1 to 5 stars.' });
  }
  const review = clean(req.body.review, 500);
  update(req.student.id, (s) => Object.assign(s, { rating, review, reviewedAt: new Date().toISOString() }));
  console.log(`Review from ${req.student.name}: ${rating} stars`);
  res.json({ ok: true });
});

// ---------- Admin pages (only you): /admin?key=YOUR_PASSWORD ----------
function isAdmin(req) {
  if (!ADMIN_PASSWORD) return false;
  const a = crypto.createHash('sha256').update(String(req.query.key || '')).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const csvCell = (v) => {
  let s = String(v);
  if (/^[=+\-@]/.test(s)) s = "'" + s; // stops spreadsheet formulas
  return '"' + s.replace(/"/g, '""') + '"';
};
const when = (d) => (d ? new Date(d).toLocaleString() : '');

app.get('/admin', (req, res) => {
  if (!isAdmin(req)) return res.status(403).send('Access denied. Add ADMIN_PASSWORD to .env, then open /admin?key=YOUR_PASSWORD');
  const list = load();
  const rated = list.filter((s) => s.rating);
  const avg = rated.length ? (rated.reduce((t, s) => t + s.rating, 0) / rated.length).toFixed(1) : '-';
  const rows = list.map((s, i) =>
    `<tr><td>${i + 1}</td><td>${esc(s.name)}</td><td>${esc(s.email || '')}</td><td>${esc(s.standard || '')}</td><td>${esc(s.school || '')}</td><td>${esc(when(s.registered))}</td><td>${esc(when(s.lastSeen))}</td><td>${esc(s.notesCount || 0)}</td><td>${s.rating ? '★'.repeat(s.rating) + ' (' + s.rating + ')' : ''}</td><td>${esc(s.review || '')}</td></tr>`).join('');
  res.send(`<!DOCTYPE html><meta charset="UTF-8"><title>Registrations</title>
  <style>body{font-family:Arial;margin:24px}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:8px 12px;text-align:left;vertical-align:top}th{background:#2b59ff;color:#fff}</style>
  <h1>Registered students (${list.length})</h1>
  <p>Average rating: <b>${avg}</b> from ${rated.length} review(s)</p>
  <p><a href="/admin.csv?key=${encodeURIComponent(req.query.key)}">Download as CSV (opens in Excel)</a></p>
  <table><tr><th>#</th><th>Name</th><th>Email</th><th>Standard</th><th>School</th><th>Registered</th><th>Last used</th><th>Notes made</th><th>Rating</th><th>Review</th></tr>${rows}</table>`);
});

app.get('/admin.csv', (req, res) => {
  if (!isAdmin(req)) return res.status(403).send('Access denied.');
  const head = ['Name', 'Email', 'Standard', 'School', 'Registered', 'Last used', 'Notes made', 'Rating', 'Review'];
  const lines = [head.map(csvCell).join(',')];
  load().forEach((s) => lines.push([
    s.name, s.email || '', s.standard || '', s.school || '', s.registered || '', s.lastSeen || '',
    s.notesCount || 0, s.rating || '', s.review || '',
  ].map(csvCell).join(',')));
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="registrations.csv"');
  res.send('\ufeff' + lines.join('\r\n'));
});

// ---------- Notes (Gemini) ----------
async function listModels() {
  const r = await fetch(`${BASE}/models?pageSize=100`, {
    headers: { 'x-goog-api-key': KEY },
    signal: AbortSignal.timeout(15000),
  });
  const data = await r.json();
  if (!r.ok) throw new Error((data.error && data.error.message) || 'Could not list models');
  return (data.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => m.name.replace('models/', ''));
}

function pickModels(all) {
  const skip = /(tts|image|live|audio|embed|robotics|computer|thinking|deep-research|native)/i;
  const flash = all.filter((n) => /flash/i.test(n) && !skip.test(n));
  flash.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  return flash.slice(0, 5);
}

async function askGemini(parts) {
  const models = pickModels(await listModels());
  console.log('Models to try:', models.join(', '));
  let last = { ok: false, status: 0, data: { error: { message: 'No model answered.' } } };

  for (let round = 1; round <= 2; round++) {
    for (const model of models) {
      try {
        console.log(`Round ${round}: asking ${model}...`);
        const response = await fetch(`${BASE}/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': KEY },
          body: JSON.stringify({ contents: [{ parts }] }),
          signal: AbortSignal.timeout(45000),
        });
        const data = await response.json();
        if (response.ok) {
          console.log(`Success with ${model}!`);
          return { ok: true, data };
        }
        console.log(`  ${model} said ${response.status}`);
        last = { ok: false, status: response.status, data };
      } catch (err) {
        console.log(`  ${model} problem: ${err.name}`);
        last = {
          ok: false,
          status: 504,
          data: { error: { message: 'Google did not answer in time. Try fewer or smaller photos.' } },
        };
      }
    }
    if (round === 1) await sleep(5000);
  }
  return last;
}

app.post('/notes', requireStudent, upload.array('pages', 10), async (req, res) => {
  try {
    if (needsProfile(req.student)) {
      return res.status(403).json({ error: 'Please choose your standard and school first.' });
    }
    if (!req.files || !req.files.length) {
      return res.status(400).json({ error: 'Choose at least one photo first.' });
    }
    console.log(`Notes requested by ${req.student.name} (${req.student.standard}, ${req.student.school})`);

    const parts = req.files.map((f) => ({
      inline_data: { mime_type: f.mimetype, data: f.buffer.toString('base64') },
    }));
    parts.push({
      text: `These are pages from a textbook chapter. The student is in ${req.student.standard}. Write clear study notes in Markdown at that level: a title (one # heading), then sections with ## headings, bullet points, and bold key terms. Use only what is on the pages. First look at which language the textbook pages are written in, whatever it is (Hindi, English, Sanskrit, Punjabi, Urdu, Tamil, French, Spanish, or any other). Write the whole notes, including the title and headings, in that same language  and its own script. If the pages mix languages, use the main language of the chapter. Write all numbers, units and formulas in plain text (for example: 1 cm = 100 km, x² + y² = r²). Never use LaTeX, never use dollar signs ($) for maths, and never use backslash commands like \\text, detect the language of the font, mostly English and according to the language of font make the notes.`,
    });

    const result = await askGemini(parts);
    if (!result.ok) {
      console.error(result.data);
      const reason = (result.data.error && result.data.error.message) || 'Unknown error';
      return res.status(500).json({ error: `Google says (${result.status}): ${reason}` });
    }

    const notes = result.data.candidates[0].content.parts.map((p) => p.text || '').join('\n');
    update(req.student.id, (s) => { s.notesCount = (s.notesCount || 0) + 1; s.lastSeen = new Date().toISOString(); });
    res.json({ notes });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: `Something went wrong: ${err.message}` });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`SnapNotes running on port ${PORT}`));
