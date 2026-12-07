import crypto from "node:crypto";
import { getApp, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { NextFunction, Request, Response } from "express";
import { settings } from "./config.js";

export interface AuthenticatedAdmin {
  uid: string;
  email: string;
  authMethod: "firebase-id-token" | "iap-jwt";
}

export interface AdminRequest extends Request {
  adminUser?: AuthenticatedAdmin;
}

function getFirebaseAdminAuth() {
  if (!settings.FIREBASE_PROJECT_ID) {
    throw new Error("FIREBASE_PROJECT_ID is not configured");
  }
  const app = getApps().length
    ? getApp()
    : initializeApp({ projectId: settings.FIREBASE_PROJECT_ID });
  return getAuth(app);
}

interface IapJwk {
  kid: string;
  kty: string;
  alg?: string;
  crv?: string;
  x?: string;
  y?: string;
}

let cachedIapKeys: { fetchedAt: number; keys: Map<string, crypto.KeyObject> } | null = null;

async function getIapPublicKey(kid: string): Promise<crypto.KeyObject | null> {
  const now = Date.now();
  if (!cachedIapKeys || now - cachedIapKeys.fetchedAt > 5 * 60 * 1000 || !cachedIapKeys.keys.has(kid)) {
    const res = await fetch("https://www.gstatic.com/iap/verify/public_key-jwk", {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch IAP public keys (${res.status})`);
    }
    const data = (await res.json()) as { keys?: IapJwk[] };
    const keyMap = new Map<string, crypto.KeyObject>();
    for (const jwk of data.keys || []) {
      if (jwk.kid) {
        keyMap.set(
          jwk.kid,
          crypto.createPublicKey({
            key: jwk as unknown as globalThis.JsonWebKey,
            format: "jwk",
          })
        );
      }
    }
    cachedIapKeys = { fetchedAt: now, keys: keyMap };
  }
  return cachedIapKeys.keys.get(kid) || null;
}

async function verifyIapAssertion(jwt: string, expectedAudience: string): Promise<{ sub: string; email: string } | null> {
  const parts = jwt.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf-8")) as {
    alg?: string;
    kid?: string;
  };
  if (header.alg !== "ES256" || !header.kid) return null;

  const publicKey = await getIapPublicKey(header.kid);
  if (!publicKey) return null;

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf-8");
  const signature = Buffer.from(sigB64, "base64url");
  // IAP uses IEEE P1363 format for ES256 JWT signatures
  const valid = crypto.verify(
    "sha256",
    signingInput,
    { key: publicKey, dsaEncoding: "ieee-p1363" },
    signature
  );
  if (!valid) return null;

  const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf-8")) as {
    iss?: string;
    aud?: string;
    email?: string;
    sub?: string;
    exp?: number;
    iat?: number;
  };
  const nowSec = Math.floor(Date.now() / 1000);
  if (
    payload.iss !== "https://cloud.google.com/iap" ||
    payload.aud !== expectedAudience ||
    typeof payload.exp !== "number" ||
    payload.exp <= nowSec ||
    typeof payload.iat !== "number" ||
    payload.iat > nowSec + 300 ||
    !payload.email
  ) {
    return null;
  }

  return {
    sub: payload.sub || "iap-admin",
    email: payload.email.trim().toLowerCase(),
  };
}

/**
 * Verifies Google Cloud IAP JWT header (with ES256 JWK signature check) when IAP_AUDIENCE is configured,
 * or verifies Firebase Google ID Token via firebase-admin verifyIdToken()
 * (verifyIdToken requires no IAM permissions and works on Starter Tier projects).
 */
export async function requireAdminAuth(
  req: AdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  // 1. Optional Google Cloud IAP assertion when running behind Cloud Run + IAP
  const iapJwtHeader = req.headers["x-goog-iap-jwt-assertion"];
  if (settings.IAP_AUDIENCE && typeof iapJwtHeader === "string" && iapJwtHeader.trim()) {
    try {
      const verified = await verifyIapAssertion(iapJwtHeader.trim(), settings.IAP_AUDIENCE);
      if (verified && verified.email === settings.ADMIN_EMAIL) {
        req.adminUser = {
          uid: verified.sub,
          email: verified.email,
          authMethod: "iap-jwt",
        };
        next();
        return;
      }
      res.status(403).json({
        detail: `Access restricted to platform administrator (${settings.ADMIN_EMAIL})`,
      });
      return;
    } catch {
      res.status(401).json({ detail: "Invalid IAP authentication assertion" });
      return;
    }
  }

  // 2. Standard Firebase ID Token (Authorization: Bearer <token>)
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({
      detail: `Administrator authentication required. Sign in with Google (${settings.ADMIN_EMAIL}).`,
    });
    return;
  }

  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    res.status(401).json({ detail: "Missing bearer authentication token" });
    return;
  }

  try {
    const auth = getFirebaseAdminAuth();
    const decoded = await auth.verifyIdToken(idToken);
    const email = (decoded.email || "").trim().toLowerCase();

    if (!decoded.email_verified) {
      res.status(403).json({
        detail: "Verified Google email address is required for administrator access.",
      });
      return;
    }

    if (email !== settings.ADMIN_EMAIL) {
      res.status(403).json({
        detail: `Access restricted to administrator (${settings.ADMIN_EMAIL}). Signed in as ${email || "unknown"}.`,
      });
      return;
    }

    req.adminUser = {
      uid: decoded.uid,
      email,
      authMethod: "firebase-id-token",
    };
    next();
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid authentication token";
    res.status(401).json({ detail: `Unauthorized: ${message}` });
  }
}
