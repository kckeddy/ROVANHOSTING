import dns from "node:dns/promises";
import { Request } from "express";
import { settings } from "./config.js";
import type { DomainRecord } from "./store.js";

export interface DnsSnapshot {
  a: string[];
  aaaa: string[];
  cname: string[];
  ns: string[];
  txt: string[];
  error: string | null;
}

export interface RdapInfo {
  status: "registered" | "available" | "unknown";
  registrar: string | null;
  nameservers: string[];
  events: Array<{ action: string; date: string }>;
  rdapStatuses: string[];
  source: string;
}

export interface DomainLookupResult {
  domain: string;
  valid: boolean;
  dns: DnsSnapshot;
  rdap: RdapInfo;
  pointsToThisServer: boolean;
  targetHost: string;
  checkedAt: string;
}

export interface DomainVerifyResult {
  verified: boolean;
  message: string;
  dns: DnsSnapshot;
  targetHost: string;
  checkedAt: string;
}

const DOMAIN_REGEX =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function normalizeDomain(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]
    .split(":")[0]
    .replace(/\.$/, "");
}

export function isValidDomain(domain: string): boolean {
  return DOMAIN_REGEX.test(domain);
}

export function getPublicOrigin(req: Request): string {
  if (settings.PUBLIC_APP_URL) {
    return settings.PUBLIC_APP_URL;
  }
  const xfProto = req.headers["x-forwarded-proto"];
  const proto = Array.isArray(xfProto)
    ? xfProto[0]
    : xfProto?.split(",")[0].trim() || req.protocol || "http";
  const xfHost = req.headers["x-forwarded-host"];
  const host = Array.isArray(xfHost)
    ? xfHost[0]
    : xfHost?.split(",")[0].trim() || req.headers.host || "localhost:3000";
  return `${proto}://${host}`;
}

export function getPublicHostname(req: Request): string {
  try {
    return new URL(getPublicOrigin(req)).hostname;
  } catch {
    return "localhost";
  }
}

async function safeDns<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await Promise.race([
      fn(),
      new Promise<T>((_, reject) =>
        setTimeout(() => reject(new Error("DNS timeout")), 4000)
      ),
    ]);
  } catch {
    return fallback;
  }
}

export async function queryLiveDns(domain: string): Promise<DnsSnapshot> {
  const [a, aaaa, cname, ns, txtNested] = await Promise.all([
    safeDns(() => dns.resolve4(domain), [] as string[]),
    safeDns(() => dns.resolve6(domain), [] as string[]),
    safeDns(() => dns.resolveCname(domain), [] as string[]),
    safeDns(() => dns.resolveNs(domain), [] as string[]),
    safeDns(() => dns.resolveTxt(domain), [] as string[][]),
  ]);

  const txt = txtNested.map((chunks) => chunks.join(""));
  const hasAny =
    a.length > 0 || aaaa.length > 0 || cname.length > 0 || ns.length > 0 || txt.length > 0;

  return {
    a,
    aaaa,
    cname: cname.map((c) => c.toLowerCase().replace(/\.$/, "")),
    ns: ns.map((n) => n.toLowerCase().replace(/\.$/, "")),
    txt,
    error: hasAny ? null : "No public DNS records found",
  };
}

function getRootDomain(domain: string): string {
  const parts = domain.split(".");
  if (parts.length <= 2) return domain;
  return parts.slice(-2).join(".");
}

let rdapBootstrapCache: Map<string, string> | null = null;

async function getRdapBaseUrl(tld: string): Promise<string | null> {
  if (!rdapBootstrapCache) {
    try {
      const res = await fetch("https://data.iana.org/rdap/dns.json");
      if (res.ok) {
        const json = (await res.json()) as {
          services?: Array<[string[], string[]]>;
        };
        const map = new Map<string, string>();
        for (const [tlds, urls] of json.services ?? []) {
          if (urls[0]) {
            const base = urls[0].replace(/\/+$/, "");
            for (const item of tlds) {
              map.set(item.toLowerCase(), base);
            }
          }
        }
        rdapBootstrapCache = map;
      }
    } catch {
      // ignore bootstrap fetch error
    }
  }
  return rdapBootstrapCache?.get(tld.toLowerCase()) ?? null;
}

export async function queryRdap(domain: string): Promise<RdapInfo> {
  const rootDomain = getRootDomain(domain);
  const tld = rootDomain.split(".").pop() || "";
  const rdapBase = await getRdapBaseUrl(tld);
  const targetUrl = rdapBase
    ? `${rdapBase}/domain/${encodeURIComponent(rootDomain)}`
    : `https://rdap.org/domain/${encodeURIComponent(rootDomain)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch(targetUrl, {
      signal: controller.signal,
      headers: {
        Accept: "application/rdap+json, application/json",
        "User-Agent": "RovanHosting/1.0",
      },
    });

    if (res.status === 404) {
      return {
        status: "available",
        registrar: null,
        nameservers: [],
        events: [],
        rdapStatuses: [],
        source: rdapBase ? new URL(rdapBase).hostname : "rdap.org",
      };
    }

    if (!res.ok) {
      // Fallback to root DNS NS/SOA check
      const [rootNs, rootSoa] = await Promise.all([
        safeDns(() => dns.resolveNs(rootDomain), [] as string[]),
        safeDns(() => dns.resolveSoa(rootDomain), null),
      ]);
      if (rootNs.length > 0 || rootSoa !== null) {
        return {
          status: "registered",
          registrar: null,
          nameservers: rootNs.map((n) => n.toLowerCase().replace(/\.$/, "")),
          events: [],
          rdapStatuses: ["active dns"],
          source: "dns",
        };
      }
      return {
        status: "unknown",
        registrar: null,
        nameservers: [],
        events: [],
        rdapStatuses: [],
        source: "dns",
      };
    }

    const data = (await res.json()) as {
      status?: string[];
      nameservers?: Array<{ ldhName?: string }>;
      events?: Array<{ eventAction?: string; eventDate?: string }>;
      entities?: Array<{
        roles?: string[];
        vcardArray?: [string, Array<[string, Record<string, unknown>, string, unknown]>];
      }>;
    };

    let registrar: string | null = null;
    for (const ent of data.entities ?? []) {
      if (ent.roles?.includes("registrar") && Array.isArray(ent.vcardArray?.[1])) {
        const fnRow = ent.vcardArray[1].find((row) => row[0] === "fn");
        if (fnRow && typeof fnRow[3] === "string") {
          registrar = fnRow[3];
          break;
        }
      }
    }

    const nameservers = (data.nameservers ?? [])
      .map((n) => (n.ldhName || "").toLowerCase().replace(/\.$/, ""))
      .filter(Boolean);

    const events = (data.events ?? [])
      .filter((e) => e.eventAction && e.eventDate)
      .map((e) => ({ action: e.eventAction!, date: e.eventDate! }));

    return {
      status: "registered",
      registrar,
      nameservers,
      events,
      rdapStatuses: data.status ?? [],
      source: rdapBase ? new URL(rdapBase).hostname : "rdap.org",
    };
  } catch {
    const [rootNs, rootSoa] = await Promise.all([
      safeDns(() => dns.resolveNs(rootDomain), [] as string[]),
      safeDns(() => dns.resolveSoa(rootDomain), null),
    ]);
    if (rootNs.length > 0 || rootSoa !== null) {
      return {
        status: "registered",
        registrar: null,
        nameservers: rootNs.map((n) => n.toLowerCase().replace(/\.$/, "")),
        events: [],
        rdapStatuses: ["active dns"],
        source: "dns",
      };
    }
    return {
      status: "unknown",
      registrar: null,
      nameservers: [],
      events: [],
      rdapStatuses: [],
      source: "dns",
    };
  } finally {
    clearTimeout(timer);
  }
}

async function checkPointsToHost(dnsSnap: DnsSnapshot, targetHost: string): Promise<boolean> {
  const cleanTarget = targetHost.toLowerCase().replace(/\.$/, "");
  if (dnsSnap.cname.some((c) => c === cleanTarget)) {
    return true;
  }
  if (dnsSnap.a.length === 0) return false;
  const targetIps = await safeDns(() => dns.resolve4(cleanTarget), [] as string[]);
  if (targetIps.length === 0) return false;
  return dnsSnap.a.some((ip) => targetIps.includes(ip));
}

export async function lookupDomain(
  rawDomain: string,
  targetHost: string
): Promise<DomainLookupResult> {
  const domain = normalizeDomain(rawDomain);
  if (!isValidDomain(domain)) {
    return {
      domain,
      valid: false,
      dns: { a: [], aaaa: [], cname: [], ns: [], txt: [], error: "Invalid domain format" },
      rdap: {
        status: "unknown",
        registrar: null,
        nameservers: [],
        events: [],
        rdapStatuses: [],
        source: "rdap.org",
      },
      pointsToThisServer: false,
      targetHost,
      checkedAt: new Date().toISOString(),
    };
  }

  const [dnsSnap, rdap] = await Promise.all([queryLiveDns(domain), queryRdap(domain)]);
  const pointsToThisServer = await checkPointsToHost(dnsSnap, targetHost);

  return {
    domain,
    valid: true,
    dns: dnsSnap,
    rdap,
    pointsToThisServer,
    targetHost,
    checkedAt: new Date().toISOString(),
  };
}

export async function verifyProjectDomain(
  record: DomainRecord,
  targetHost: string
): Promise<DomainVerifyResult> {
  const [dnsSnap, verifySubTxt] = await Promise.all([
    queryLiveDns(record.domain),
    safeDns(() => dns.resolveTxt(`_rovan-verify.${record.domain}`), [] as string[][]),
  ]);

  const allTxt = [
    ...dnsSnap.txt,
    ...verifySubTxt.map((chunks) => chunks.join("")),
  ];

  const hasTxtMatch = allTxt.some((t) => t.includes(record.verificationToken));
  const pointsToHost = await checkPointsToHost(dnsSnap, targetHost);

  let message = "";
  let verified = false;

  if (pointsToHost && hasTxtMatch) {
    verified = true;
    message = `Verified: DNS points to ${targetHost} and TXT verification record matched.`;
  } else if (pointsToHost) {
    verified = true;
    message = `Verified: DNS resolves to ${targetHost}.`;
  } else if (hasTxtMatch) {
    verified = true;
    message = `TXT ownership verified. Add CNAME -> ${targetHost} to route live web traffic.`;
  } else if (dnsSnap.a.length > 0 || dnsSnap.cname.length > 0) {
    const current = dnsSnap.cname[0] || dnsSnap.a.join(", ");
    message = `DNS currently points to ${current}. Update CNAME to ${targetHost} or add TXT ${record.verificationToken}.`;
  } else {
    message = `No DNS records found yet for ${record.domain}. Add CNAME -> ${targetHost} or TXT ${record.verificationToken} at your DNS provider.`;
  }

  return {
    verified,
    message,
    dns: { ...dnsSnap, txt: allTxt },
    targetHost,
    checkedAt: new Date().toISOString(),
  };
}
