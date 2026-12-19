const fs = require('fs');
const path = require('path');
const { sanitizeLegacyLessonQuestions } = require('../../engine/subject-loader.js');

module.exports = (req, res) => {
  try {
    const { subject, mode } = req.query || {};

    if (!subject || typeof subject !== 'string' || !/^[a-z0-9_]+$/.test(subject)) {
      return res.status(400).json({ error: 'Invalid subject name' });
    }

    const dataDir = path.resolve(process.cwd(), 'data');
    const targetFile = path.resolve(dataDir, `${subject}.json`);

    // Guard against path traversal
    if (!targetFile.startsWith(dataDir) || path.dirname(targetFile) !== dataDir) {
      return res.status(400).json({ error: 'Invalid path' });
    }

    if (!fs.existsSync(targetFile)) {
      return res.status(404).json({ error: 'Subject not found' });
    }

    let data = JSON.parse(fs.readFileSync(targetFile, 'utf8'));

    // If requested in exam mode, sanitize to prevent answer key leakage
    if (mode === 'exam' || req.headers['x-exam-mode'] === 'true') {
      res.setHeader('Cache-Control', 'no-store');
      data = sanitizeLegacyLessonQuestions(data);
    }

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.status(200).json(data);
  } catch (error) {
    res.status(500).json({ error: 'Failed to load data' });
  }
};
