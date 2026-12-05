const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

function getJwtSecret() {
  const secret = process.env.JWT_SECRET || process.env.APP_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error('JWT_SECRET or APP_SECRET (min 16 chars) must be set in environment');
  }
  return secret;
}

async function loginUser(db, { email, password }) {
  const [rows] = await db.execute(
    `SELECT user_id, email, password_hash, role, supplier_id FROM auth_users WHERE email = ?`,
    [email]
  );
  if (rows.length === 0) {
    const err = new Error('Invalid email or password');
    err.statusCode = 401;
    throw err;
  }

  const user = rows[0];
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) {
    const err = new Error('Invalid email or password');
    err.statusCode = 401;
    throw err;
  }

  const token = jwt.sign(
    {
      userId: user.user_id,
      email: user.email,
      role: user.role,
      supplierId: user.supplier_id,
    },
    getJwtSecret(),
    { expiresIn: '24h' }
  );

  return {
    token,
    user: {
      userId: user.user_id,
      email: user.email,
      role: user.role,
      supplierId: user.supplier_id,
    },
  };
}

function requireAuth(requiredRole = null) {
  return (req, res, next) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) {
      return res.status(401).json({ success: false, error: 'Authentication required' });
    }

    try {
      const payload = jwt.verify(token, getJwtSecret());
      if (requiredRole && payload.role !== requiredRole) {
        return res.status(403).json({ success: false, error: 'Forbidden: insufficient role' });
      }
      req.user = payload;
      next();
    } catch (err) {
      return res.status(401).json({ success: false, error: 'Invalid or expired token' });
    }
  };
}

async function createAuthAccount(db, { email, password, role, supplierId = null }) {
  const hash = await bcrypt.hash(password, 10);
  await db.execute(
    `INSERT INTO auth_users (email, password_hash, role, supplier_id)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role = VALUES(role), supplier_id = VALUES(supplier_id)`,
    [email, hash, role, supplierId]
  );
}

module.exports = {
  loginUser,
  requireAuth,
  createAuthAccount,
};
