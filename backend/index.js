const express = require('express');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const http = require('http');
const cors = require('cors');
const fs = require('fs'); // для чтения папки models

const { db, init } = require('./db');

init();

const app = express();
const server = http.createServer(app);
const io = require('socket.io')(server, {
  cors: { origin: '*' }
});

app.use(cors());
app.use(express.json());

// Явно указываем MIME-тип для .wasm файлов
express.static.mime.define({ 'application/wasm': ['wasm'] });

// Статическая раздача моделей с правильными заголовками для .wasm
app.use('/models', express.static(path.join(__dirname, 'models'), {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.wasm')) {
      res.set('Content-Type', 'application/wasm');
    }
  }
}));

// ---------- НОВЫЙ МАРШРУТ: список доступных .ifc файлов ----------
app.get('/api/models/files', (req, res) => {
  const modelsPath = path.join(__dirname, 'models');
  fs.readdir(modelsPath, (err, files) => {
    if (err) return res.status(500).json({ error: err.message });
    const ifcFiles = files.filter(file => file.toLowerCase().endsWith('.ifc'));
    res.json(ifcFiles);
  });
});

// GET /api/models  -> list available models
app.get('/api/models', (req, res) => {
  db.all('SELECT id, name FROM models', [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// GET /api/models/:name/file -> returns file url (redirect)
app.get('/api/models/:name/file', (req, res) => {
  const name = req.params.name;
  res.redirect(`/models/${encodeURIComponent(name)}`);
});

// POST /api/models/:name/init
app.post('/api/models/:name/init', (req, res) => {
  const modelName = req.params.name;
  const elements = req.body.elements || [];

  db.get('SELECT id FROM models WHERE name = ?', [modelName], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });

    const now = new Date().toISOString();

    function createModelAndInsert() {
      const modelId = uuidv4();
      const filePath = `models/${modelName}`;
      db.run(
        'INSERT INTO models (id, name, file_path, created_at) VALUES (?, ?, ?, ?)',
        [modelId, modelName, filePath, now],
        function (err2) {
          if (err2) return res.status(500).json({ error: err2.message });
          insertElements(modelId);
        }
      );
    }

    function insertElements(modelId) {
      const stmt = db.prepare(
        `INSERT OR IGNORE INTO elements (id, model_id, global_id, express_id, current_status, last_modified_by, last_modified_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      db.serialize(() => {
        elements.forEach((el) => {
          const id = uuidv4();
          stmt.run(
            id,
            modelId,
            el.globalId,
            el.expressId || null,
            'NOT_CHECKED',
            null,
            null
          );
        });
        stmt.finalize(() => {
          db.all('SELECT * FROM elements WHERE model_id = ?', [modelId], (err3, rows) => {
            if (err3) return res.status(500).json({ error: err3.message });
            res.json({ modelId, elements: rows });
          });
        });
      });
    }

    if (!row) {
      createModelAndInsert();
    } else {
      insertElements(row.id);
    }
  });
});

// GET /api/models/:name/elements
app.get('/api/models/:name/elements', (req, res) => {
  const modelName = req.params.name;
  db.get('SELECT id FROM models WHERE name = ?', [modelName], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!row) return res.json({ elements: [] });
    db.all('SELECT * FROM elements WHERE model_id = ?', [row.id], (err2, rows) => {
      if (err2) return res.status(500).json({ error: err2.message });
      res.json({ elements: rows });
    });
  });
});

// POST /api/elements/:globalId/status
app.post('/api/elements/:globalId/status', (req, res) => {
  const globalId = req.params.globalId;
  const { newStatus, userName } = req.body;
  db.get('SELECT * FROM elements WHERE global_id = ?', [globalId], (err, el) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!el) return res.status(404).json({ error: 'Element not found' });
    const oldStatus = el.current_status;
    const now = new Date().toISOString();
    db.run(
      'UPDATE elements SET current_status = ?, last_modified_by = ?, last_modified_at = ? WHERE id = ?',
      [newStatus, userName || null, now, el.id],
      function (err2) {
        if (err2) return res.status(500).json({ error: err2.message });
        const histId = uuidv4();
        db.run(
          'INSERT INTO status_history (id, element_id, old_status, new_status, user_name, timestamp) VALUES (?, ?, ?, ?, ?, ?)',
          [histId, el.id, oldStatus, newStatus, userName || null, now],
          (err3) => {
            if (err3) return res.status(500).json({ error: err3.message });
            io.emit('elementUpdated', { globalId, newStatus, userName, last_modified_at: now });
            res.json({ success: true });
          }
        );
      }
    );
  });
});

// POST /api/elements/:globalId/comment
app.post('/api/elements/:globalId/comment', (req, res) => {
  const globalId = req.params.globalId;
  const { text, authorName, status } = req.body;
  db.get('SELECT * FROM elements WHERE global_id = ?', [globalId], (err, el) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!el) return res.status(404).json({ error: 'Element not found' });
    const now = new Date().toISOString();
    const commentId = uuidv4();
    db.run(
      'INSERT INTO comments (id, element_id, author_name, text, created_at, status_at_moment) VALUES (?, ?, ?, ?, ?, ?)',
      [commentId, el.id, authorName || null, text || '', now, status || null],
      (err2) => {
        if (err2) return res.status(500).json({ error: err2.message });
        if (status) {
          db.run(
            'UPDATE elements SET current_status = ?, last_modified_by = ?, last_modified_at = ? WHERE id = ?',
            [status, authorName || null, now, el.id],
            function (err3) {
              if (err3) return res.status(500).json({ error: err3.message });
              const histId = uuidv4();
              db.run(
                'INSERT INTO status_history (id, element_id, old_status, new_status, user_name, timestamp) VALUES (?, ?, ?, ?, ?, ?)',
                [histId, el.id, el.current_status, status, authorName || null, now],
                (err4) => {
                  if (err4) return res.status(500).json({ error: err4.message });
                  io.emit('elementUpdated', { globalId, newStatus: status, userName: authorName, last_modified_at: now });
                  res.json({ success: true });
                }
              );
            }
          );
        } else {
          io.emit('commentAdded', { globalId, commentId });
          res.json({ success: true });
        }
      }
    );
  });
});

// GET comments
app.get('/api/elements/:globalId/comments', (req, res) => {
  const globalId = req.params.globalId;
  db.get('SELECT id FROM elements WHERE global_id = ?', [globalId], (err, el) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!el) return res.json({ comments: [] });
    db.all('SELECT * FROM comments WHERE element_id = ? ORDER BY created_at ASC', [el.id], (err2, rows) => {
      if (err2) return res.status(500).json({ error: err2.message });
      res.json({ comments: rows });
    });
  });
});

// GET history
app.get('/api/elements/:globalId/history', (req, res) => {
  const globalId = req.params.globalId;
  db.get('SELECT id FROM elements WHERE global_id = ?', [globalId], (err, el) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!el) return res.json({ history: [] });
    db.all('SELECT * FROM status_history WHERE element_id = ? ORDER BY timestamp ASC', [el.id], (err2, rows) => {
      if (err2) return res.status(500).json({ error: err2.message });
      res.json({ history: rows });
    });
  });
});

// health
app.get('/health', (req, res) => res.json({ ok: true }));

// Socket.IO
io.on('connection', (socket) => {
  console.log('Socket connected', socket.id);
  socket.on('disconnect', () => console.log('Socket disconnected', socket.id));
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Backend listening on http://localhost:${PORT}`);
  console.log(`Serve your IFC files from backend/models/ and access via http://localhost:${PORT}/models/your.ifc`);
});