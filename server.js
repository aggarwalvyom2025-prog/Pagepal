require('dotenv').config();
const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const upload = multer({ storage: multer.memoryStorage() });
const KEY = process.env.GEMINI_API_KEY;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Registration storage (a simple file, no database needed) ----------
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
const clean = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);

function requireStudent(req, res, next) {
  const id = req.get('x-student-id');
  const student = load().find((s) => s.id === id);
  if (!student) return res.status(401).json({ error: 'Please register first.' });
  req.student = student;
  next();
}

app.use(express.static('public'));

// Register a student
app.post('/register', express.json(), (req, res) => {
  const name = clean(req.body.name, 60);
  const school = clean(req.body.school, 100);
  const email = clean(req.body.email, 100).toLowerCase();
  const standard = String(req.body.standard || '');
  if (name.length < 2 || school.length < 2 || !STANDARDS.includes(standard)) {
    return res.status(400).json({ error: 'Please fill in your name, standard and school.' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  const list = load();
  let student = list.find((s) => s.email === email);
  if (student) {
    Object.assign(student, { name, standard, school }); // same email = same student
  } else {
    student = { id: crypto.randomUUID(), name, email, standard, school, registered: new Date().toISOString() };
    list.push(student);
  }
  save(list);
  console.log(`Registration: ${name}, ${email}, ${standard}, ${school}`);
  res.json({ id: student.id, name: student.name });
});

// Check that a saved registration is still valid
app.get('/me', requireStudent, (req, res) => {
  res.json({ name: req.student.name, standard: req.student.standard, school: req.student.school });
});

// ---------- Admin pages (only you): /admin?key=YOUR_PASSWORD ----------
function isAdmin(req) {
  if (!ADMIN_PASSWORD) return false;
  const a = crypto.createHash('sha256').update(String(req.query.key || '')).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;',
