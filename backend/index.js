const express = require('express');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const http = require('http');
const cors = require('cors');
const fs = require('fs');
const multer = require('multer');
const { db, init } = require('./db');

init();

const app = express();
const server = http.createServer(app);
const io = require('socket.io')(server, { cors: { origin: '*' } });

app.use(cors());
app.use(express.json());
express.static.mime.define({ 'application/wasm': ['wasm'] });

const MODELS_DIR = path.join(__dirname, 'models');
if (!fs.existsSync(MODELS_DIR)) fs.mkdirSync(MODELS_DIR, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, MODELS_DIR),
    filename:    (req, file, cb) => cb(null, file.originalname),
  }),
  fileFilter: (req, file, cb) =>
    file.originalname.toLowerCase().endsWith('.ifc') ? cb(null, true) : cb(new Error('Only .ifc')),
});

app.use('/models', express.static(MODELS_DIR, {
  setHeaders: (res, fp) => { if (fp.endsWith('.wasm')) res.set('Content-Type', 'application/wasm'); },
}));

app.get('/api/models/files', (req, res) => {
  fs.readdir(MODELS_DIR, (err, files) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(files.filter(f => f.toLowerCase().endsWith('.ifc')));
  });
});

app.post('/api/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file' });
  io.emit('fileListChanged');
  res.json({ fileName: req.file.originalname });
});

app.post('/api/models/:name/init', (req, res) => {
  const modelName = req.params.name;
  const elements  = req.body.elements || [];
  const now       = new Date().toISOString();

  db.get('SELECT id FROM models WHERE name = ?', [modelName], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });

    const proceed = (modelId) => {
      const stmt = db.prepare(
        `INSERT OR IGNORE INTO elements (id, model_id, global_id, express_id, current_status, last_modified_by, last_modified_at)
         VALUES (?, ?, ?, ?, 'NOT_CHECKED', NULL, NULL)`
      );
      db.serialize(() => {
        elements.forEach(el => stmt.run(uuidv4(), modelId, el.globalId, el.expressId || null));
        stmt.finalize(() => {
          db.all('SELECT * FROM elements WHERE model_id = ?', [modelId], (e, rows) => {
            if (e) return res.status(500).json({ error: e.message });
            res.json({ modelId, elements: rows });
          });
        });
      });
    };

    if (row) { proceed(row.id); }
    else {
      const modelId = uuidv4();
      db.run('INSERT INTO models (id, name, file_path, created_at) VALUES (?,?,?,?)',
        [modelId, modelName, `models/${modelName}`, now],
        (e) => { if (e) return res.status(500).json({ error: e.message }); proceed(modelId); }
      );
    }
  });
});

app.get('/api/models/:name/elements', (req, res) => {
  db.get('SELECT id FROM models WHERE name = ?', [req.params.name], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!row) return res.json({ elements: [] });
    db.all('SELECT * FROM elements WHERE model_id = ?', [row.id], (e, rows) => {
      if (e) return res.status(500).json({ error: e.message });
      res.json({ elements: rows });
    });
  });
});

// Создать элемент если не существует
function getOrCreateElement(globalId, callback) {
  db.get('SELECT * FROM elements WHERE global_id = ?', [globalId], (err, el) => {
    if (err) return callback(err);
    if (el)  return callback(null, el);
    const now = new Date().toISOString();
    db.get('SELECT id FROM models WHERE name = ?', ['unknown'], (err2, model) => {
      if (err2) return callback(err2);
      const insertEl = (modelId) => {
        const id = uuidv4();
        db.run(
          `INSERT INTO elements (id, model_id, global_id, express_id, current_status, last_modified_by, last_modified_at)
           VALUES (?, ?, ?, NULL, 'NOT_CHECKED', NULL, NULL)`,
          [id, modelId, globalId],
          (e) => { if (e) return callback(e); db.get('SELECT * FROM elements WHERE id = ?', [id], callback); }
        );
      };
      if (model) { insertEl(model.id); }
      else {
        const modelId = uuidv4();
        db.run('INSERT INTO models (id, name, file_path, created_at) VALUES (?,?,?,?)',
          [modelId, 'unknown', 'unknown', now],
          (e) => { if (e) return callback(e); insertEl(modelId); }
        );
      }
    });
  });
}

app.post('/api/elements/:globalId/status', (req, res) => {
  const { globalId } = req.params;
  const { newStatus, userName, userRole } = req.body;
  const now = new Date().toISOString();

  getOrCreateElement(globalId, (err, el) => {
    if (err) return res.status(500).json({ error: err.message });
    const oldStatus = el.current_status;
    db.run('UPDATE elements SET current_status=?, last_modified_by=?, last_modified_at=? WHERE id=?',
      [newStatus, userName || null, now, el.id],
      (err2) => {
        if (err2) return res.status(500).json({ error: err2.message });
        db.run(
          'INSERT INTO status_history (id, element_id, old_status, new_status, user_name, user_role, timestamp) VALUES (?,?,?,?,?,?,?)',
          [uuidv4(), el.id, oldStatus, newStatus, userName || null, userRole || null, now],
          (err3) => {
            if (err3) return res.status(500).json({ error: err3.message });
            io.emit('elementUpdated', { globalId, newStatus, userName, userRole, last_modified_at: now });
            res.json({ success: true });
          }
        );
      }
    );
  });
});

app.post('/api/elements/:globalId/comment', (req, res) => {
  const { globalId } = req.params;
  const { text, authorName, authorRole, status } = req.body;
  const now = new Date().toISOString();
  const commentId = uuidv4();

  getOrCreateElement(globalId, (err, el) => {
    if (err) return res.status(500).json({ error: err.message });
    const oldStatus = el.current_status;

    db.run(
      'INSERT INTO comments (id, element_id, author_name, author_role, text, created_at, status_at_moment) VALUES (?,?,?,?,?,?,?)',
      [commentId, el.id, authorName || null, authorRole || null, text || '', now, status || null],
      (err2) => {
        if (err2) return res.status(500).json({ error: err2.message });

        io.emit('commentAdded', {
          globalId, commentId,
          authorName: authorName || null,
          authorRole: authorRole || null,
          text: text || '',
          created_at: now,
          status_at_moment: status || null,
        });

        if (!status) return res.json({ success: true });

        db.run('UPDATE elements SET current_status=?, last_modified_by=?, last_modified_at=? WHERE id=?',
          [status, authorName || null, now, el.id],
          (err3) => {
            if (err3) return res.status(500).json({ error: err3.message });
            db.run(
              'INSERT INTO status_history (id, element_id, old_status, new_status, user_name, user_role, timestamp) VALUES (?,?,?,?,?,?,?)',
              [uuidv4(), el.id, oldStatus, status, authorName || null, authorRole || null, now],
              (err4) => {
                if (err4) return res.status(500).json({ error: err4.message });
                io.emit('elementUpdated', { globalId, newStatus: status, userName: authorName, userRole: authorRole, last_modified_at: now });
                res.json({ success: true });
              }
            );
          }
        );
      }
    );
  });
});

app.get('/api/elements/:globalId/comments', (req, res) => {
  db.get('SELECT id FROM elements WHERE global_id = ?', [req.params.globalId], (err, el) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!el) return res.json({ comments: [] });
    db.all('SELECT * FROM comments WHERE element_id = ? ORDER BY created_at ASC', [el.id], (e, rows) => {
      if (e) return res.status(500).json({ error: e.message });
      res.json({ comments: rows });
    });
  });
});

app.get('/api/elements/:globalId/history', (req, res) => {
  db.get('SELECT id FROM elements WHERE global_id = ?', [req.params.globalId], (err, el) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!el) return res.json({ history: [] });
    db.all('SELECT * FROM status_history WHERE element_id = ? ORDER BY timestamp ASC', [el.id], (e, rows) => {
      if (e) return res.status(500).json({ error: e.message });
      res.json({ history: rows });
    });
  });
});

app.get('/health', (req, res) => res.json({ ok: true }));

io.on('connection', (socket) => {
  console.log('Socket connected:', socket.id);
  socket.on('disconnect', () => console.log('Socket disconnected:', socket.id));
});

process.on('uncaughtException', (err) => console.error('Uncaught Exception:', err));

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Backend → http://localhost:${PORT}`));
