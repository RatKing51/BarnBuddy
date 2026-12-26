const { clerkClient } = require("@clerk/express");
const pool = require("../data-source");
const withTransaction = require("../utils/withTransaction");

let schemaReadyPromise;

function ensureSchema() {
  if (!schemaReadyPromise) {
    schemaReadyPromise = pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        name TEXT,
        email TEXT UNIQUE NOT NULL,
        password TEXT
      );

      CREATE TABLE IF NOT EXISTS herds (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        location TEXT DEFAULT ''
      );

      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS clerk_user_id TEXT UNIQUE,
        ADD COLUMN IF NOT EXISTS subscription_plan TEXT DEFAULT 'free',
        ADD COLUMN IF NOT EXISTS subscription_status TEXT DEFAULT 'free',
        ADD COLUMN IF NOT EXISTS subscription_source TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS subscription_expires_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS onboarding_required BOOLEAN DEFAULT false,
        ADD COLUMN IF NOT EXISTS onboarding_completed BOOLEAN DEFAULT false,
        ADD COLUMN IF NOT EXISTS user_type TEXT,
        ADD COLUMN IF NOT EXISTS primary_species TEXT[] DEFAULT ARRAY[]::TEXT[],
        ADD COLUMN IF NOT EXISTS herd_size_range TEXT,
        ADD COLUMN IF NOT EXISTS main_goal TEXT,
        ADD COLUMN IF NOT EXISTS setup_mode TEXT,
        ADD COLUMN IF NOT EXISTS created_first_animal BOOLEAN DEFAULT false,
        ADD COLUMN IF NOT EXISTS care_window_days INTEGER DEFAULT 7,
        ADD COLUMN IF NOT EXISTS dashboard_density TEXT DEFAULT 'comfortable',
        ADD COLUMN IF NOT EXISTS app_theme TEXT DEFAULT 'dark',
        ADD COLUMN IF NOT EXISTS animal_primary_identifier TEXT DEFAULT 'name',
        ADD COLUMN IF NOT EXISTS email_updates BOOLEAN DEFAULT true,
        ADD COLUMN IF NOT EXISTS automatic_reminders BOOLEAN DEFAULT false;

      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS subscription_is_premium BOOLEAN DEFAULT false;

      ALTER TABLE users
        ALTER COLUMN subscription_is_premium DROP DEFAULT;

      ALTER TABLE users
        ALTER COLUMN subscription_is_premium TYPE BOOLEAN
        USING CASE
          WHEN subscription_is_premium::text IN ('true', 't', '1', 'yes', 'premium') THEN true
          ELSE false
        END;

      ALTER TABLE users
        ALTER COLUMN subscription_is_premium SET DEFAULT false;

      ALTER TABLE herds
        ADD COLUMN IF NOT EXISTS record_version INTEGER NOT NULL DEFAULT 1,
        ADD COLUMN IF NOT EXISTS description TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS location TEXT DEFAULT ''
    `);
  }

  return schemaReadyPromise;
}

function getClaimValue(claims, keys) {
  for (const key of keys) {
    if (claims[key]) return claims[key];
  }

  return null;
}

function getFallbackEmailForClerkUserId(clerkUserId) {
  return `clerk-${clerkUserId}@users.barnbuddy.local`;
}

function getEmailAddressValue(emailAddress) {
  return emailAddress?.email_address || emailAddress?.emailAddress || null;
}

function getEmailFromClerkUser(clerkUser) {
  const emailAddresses = clerkUser.email_addresses || clerkUser.emailAddresses || [];
  const primaryEmailId = clerkUser.primary_email_address_id || clerkUser.primaryEmailAddressId;
  const primaryEmail =
    clerkUser.primaryEmailAddress ||
    emailAddresses.find(
      (email) => email.id === primaryEmailId
    );

  return (
    getEmailAddressValue(primaryEmail) ||
    getEmailAddressValue(emailAddresses[0]) ||
    null
  );
}

function getNameFromClerkUser(clerkUser, fallbackEmail) {
  return (
    clerkUser.full_name ||
    clerkUser.fullName ||
    [clerkUser.first_name, clerkUser.last_name].filter(Boolean).join(" ") ||
    [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ") ||
    clerkUser.username ||
    fallbackEmail
  );
}

async function getClerkProfileFromAuth(auth) {
  const claims = auth.sessionClaims || {};
  let email = getClaimValue(claims, [
    "email",
    "email_address",
    "primary_email_address",
    "primaryEmailAddress",
  ]);
  let name = getClaimValue(claims, [
    "name",
    "full_name",
    "fullName",
    "first_name",
    "firstName",
  ]);

  if (!email) {
    if (!process.env.CLERK_SECRET_KEY || process.env.CLERK_SECRET_KEY === "YOUR_CLERK_SECRET_KEY") {
      throw new Error("CLERK_SECRET_KEY is required to link Clerk users to BarnBuddy records by email.");
    }

    try {
      const clerkUser = await clerkClient.users.getUser(auth.userId);
      email = getEmailFromClerkUser(clerkUser);
      name = getNameFromClerkUser(clerkUser, email);
    } catch (err) {
      console.warn("Could not fetch Clerk user profile; using Clerk-id fallback email.", {
        clerkUserId: auth.userId,
        error: err.message,
      });
    }
  }

  if (!email) {
    email = getFallbackEmailForClerkUserId(auth.userId);
    name = name || email;
    console.warn("Clerk user did not expose an email address; using Clerk-id fallback email.", {
      clerkUserId: auth.userId,
      fallbackEmail: email,
    });
  }

  return { clerkUserId: auth.userId, email, name };
}

function getClerkProfileFromWebhookUser(clerkUser) {
  const email = getEmailFromClerkUser(clerkUser) || getFallbackEmailForClerkUserId(clerkUser.id);

  return {
    clerkUserId: clerkUser.id,
    email,
    name: getNameFromClerkUser(clerkUser, email),
  };
}

async function findOrCreateLocalUser({ clerkUserId, email, name }) {
  await ensureSchema();
  // Avoid a write (and a row lock) on every dashboard read.
  const existing = await pool.query(
    `SELECT id, name, email FROM users
     WHERE clerk_user_id = $1 AND email = $2 AND name IS NOT DISTINCT FROM $3
       AND EXISTS (SELECT 1 FROM herds WHERE user_id = users.id)`,
    [clerkUserId, email, name]
  );
  if (existing.rows.length) return existing.rows[0];

  return withTransaction(async (client) => {
    // Lock even before a users row exists. Requests and webhooks can arrive
    // together, including on different server instances.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('barnbuddy-user'), hashtext($1))", [clerkUserId]);
    const { rows } = await client.query(
      `SELECT id, clerk_user_id, name, email FROM users
       WHERE clerk_user_id = $1 OR LOWER(email) = LOWER($2)
       ORDER BY id FOR UPDATE`,
      [clerkUserId, email]
    );
    const linked = rows.find(row => row.clerk_user_id === clerkUserId);
    const other = rows.find(row => row !== linked);
    let user;
    if (linked && (other || email === getFallbackEmailForClerkUserId(clerkUserId))) {
      // A temporary profile lookup failure or email collision must never move a farm.
      user = { id: linked.id, name: linked.name, email: linked.email };
    } else if (linked || other) {
      if (!linked && (other.clerk_user_id || rows.length !== 1)) {
        throw new Error("Email already belongs to another account.");
      }
      const updated = await client.query(
        `UPDATE users SET clerk_user_id = $1, name = $2, email = $3
         WHERE id = $4 RETURNING id, name, email`,
        [clerkUserId, name, email, (linked || other).id]
      );
      user = updated.rows[0];
    } else {
      const inserted = await client.query(
        `INSERT INTO users (clerk_user_id, name, email, password, onboarding_required, onboarding_completed)
         VALUES ($1, $2, $3, 'clerk_managed', true, false)
         RETURNING id, name, email`,
        [clerkUserId, name, email]
      );
      user = inserted.rows[0];
    }

    await client.query(
      `INSERT INTO herds (user_id, name, description, location)
       SELECT $1, 'Default Herd', '', '' WHERE NOT EXISTS (SELECT 1 FROM herds WHERE user_id = $1)`,
      [user.id]
    );
    return user;
  });
}

async function findOrCreateLocalUserFromAuth(auth) {
  return findOrCreateLocalUser(await getClerkProfileFromAuth(auth));
}

async function syncClerkWebhookUser(clerkUser) {
  return findOrCreateLocalUser(getClerkProfileFromWebhookUser(clerkUser));
}

module.exports = {
  ensureSchema,
  findOrCreateLocalUserFromAuth,
  syncClerkWebhookUser,
};
