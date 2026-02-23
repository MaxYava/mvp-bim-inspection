const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const dbFile = path.join(__dirname, 'data.sqlite');
const db = new sqlite3.Database(dbFile);

function init() {
  db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS models (
      id TEXT PRIMARY KEY, name TEXT, file_path TEXT, created_at TEXT
    );`);

    db.run(`CREATE TABLE IF NOT EXISTS elements (
      id TEXT PRIMARY KEY, model_id TEXT, global_id TEXT, express_id INTEGER,
      current_status TEXT, last_modified_by TEXT, last_modified_at TEXT,
      FOREIGN KEY (model_id) REFERENCES models(id) ON DELETE CASCADE
    );`);

    db.run(`CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY, element_id TEXT,
      author_name TEXT, author_role TEXT,
      text TEXT, created_at TEXT, status_at_moment TEXT,
      FOREIGN KEY (element_id) REFERENCES elements(id) ON DELETE CASCADE
    );`);

    db.run(`CREATE TABLE IF NOT EXISTS status_history (
      id TEXT PRIMARY KEY, element_id TEXT,
      old_status TEXT, new_status TEXT, user_name TEXT, user_role TEXT, timestamp TEXT,
      FOREIGN KEY (element_id) REFERENCES elements(id) ON DELETE CASCADE
    );`);

    // Миграция: добавляем колонки если их нет (для существующих БД)
    db.run(`ALTER TABLE comments ADD COLUMN author_role TEXT`, () => {/* ignore if exists */});
    db.run(`ALTER TABLE status_history ADD COLUMN user_role TEXT`, () => {/* ignore if exists */});
  });
}

module.exports = { db, init };
