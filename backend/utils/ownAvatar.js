// The caller's own photo, for a live event that shows their face.
const pool = require('../config/database');

async function ownAvatar(userId, db = pool) {
  try {
    const r = await db.query(
      `SELECT CASE WHEN LENGTH(profile_image_url) > 12000 THEN NULL ELSE profile_image_url END AS url
         FROM users WHERE id = $1`,
      [userId]
    );
    return (r.rows[0] && r.rows[0].url) || null;
  } catch {
    return null;
  }
}

module.exports = { ownAvatar };
