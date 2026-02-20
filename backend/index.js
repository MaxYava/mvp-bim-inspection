const express = require('express');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const http = require('http');
const cors = require('cors');
const fs = require('fs').promises;

const { db, init } = require('./db');

init();

const app = express();
const server = http.createServer(app);
const io = require('socket.io')(server, {
  cors: { origin: '*' }
});

app.use(cors());
app.use(express.json());

// Статическая раздача моделей с правильными заголовками для .wasm
app.use('/models', express.static(path.join(__dirname, 'models'), {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.wasm')) {
      res.set('Content-Type', 'application/wasm');
    }
  }
}));

// ---------- SIMPLE ROUTES ----------

// GET /api/models -> list available models (files in models folder)
app.get('/api/models', async (req, res) => {
  try {
    const files = await fs.readdir(path.join(__dirname, 'models'));
    const ifcFiles = files.filter(f => f.toLowerCase().endsWith('.ifc'));
    res.json(ifcFiles);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/models/db -> list models from database
app.get('/api/models/db', (req, res) => {
  db.all('SELECT id, name, created_at FROM models', [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// GET /api/models/:name/file -> returns file url (we serve under /models/)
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

// POST /api/models/:modelId/elements/:globalId/status
app.post('/api/models/:modelId/elements/:globalId/status', (req, res) => {
  const { modelId, globalId } = req.params;
  const { newStatus, userName } = req.body;
  db.get('SELECT * FROM elements WHERE model_id = ? AND global_id = ?', [modelId, globalId], (err, el) => {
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
            io.emit('elementUpdated', { modelId, globalId, newStatus, userName, last_modified_at: now });
            res.json({ success: true });
          }
        );
      }
    );
  });
});

// POST /api/models/:modelId/elements/:globalId/comment
app.post('/api/models/:modelId/elements/:globalId/comment', (req, res) => {
  const { modelId, globalId } = req.params;
  const { text, authorName, status } = req.body;
  db.get('SELECT * FROM elements WHERE model_id = ? AND global_id = ?', [modelId, globalId], (err, el) => {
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
                  io.emit('elementUpdated', { modelId, globalId, newStatus: status, userName: authorName, last_modified_at: now });
                  res.json({ success: true });
                }
              );
            }
          );
        } else {
          io.emit('commentAdded', { modelId, globalId, commentId });
          res.json({ success: true });
        }
      }
    );
  });
});

// GET /api/models/:modelId/elements/:globalId/comments
app.get('/api/models/:modelId/elements/:globalId/comments', (req, res) => {
  const { modelId, globalId } = req.params;
  db.get('SELECT id FROM elements WHERE model_id = ? AND global_id = ?', [modelId, globalId], (err, el) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!el) return res.json({ comments: [] });
    db.all('SELECT * FROM comments WHERE element_id = ? ORDER BY created_at ASC', [el.id], (err2, rows) => {
      if (err2) return res.status(500).json({ error: err2.message });
      res.json({ comments: rows });
    });
  });
});

// GET /api/models/:modelId/elements/:globalId/history
app.get('/api/models/:modelId/elements/:globalId/history', (req, res) => {
  const { modelId, globalId } = req.params;
  db.get('SELECT id FROM elements WHERE model_id = ? AND global_id = ?', [modelId, globalId], (err, el) => {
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