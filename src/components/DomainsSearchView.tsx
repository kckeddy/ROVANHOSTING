import React, { useCallback, useEffect, useState } from "react";
import { Check, Copy, ExternalLink, Globe, Search } from "lucide-react";
import { api } from "../api";
import type { DirectoryResponse, DomainLookupResult, HostInfo, Project } from "../types";

interface DomainsSearchViewProps {
  projects: Project[];
  onSelectProject: (id: number) => void;
}

export const DomainsSearchView: React.FC<DomainsSearchViewProps> = ({
  projects,
  onSelectProject,
}) => {
  const [hostInfo, setHostInfo] = useState<HostInfo | null>(null);
  const [domainQuery, setDomainQuery] = useState("");
  const [lookingUp, setLookingUp] = useState(false);
  const [lookupResult, setLookupResult] = useState<DomainLookupResult | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);

  const [bindProjectId, setBindProjectId] = useState<number | "">("");
  const [bindMessage, setBindMessage] = useState<{ type: "ok" | "error"; text: string } | null>(
    null
  );

  const [dirSearch, setDirSearch] = useState("");
  const [directory, setDirectory] = useState<DirectoryResponse | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const loadDirectory = useCallback(async (q = "") => {
    try {
      const res = await api.getDirectory(q);
      setDirectory(res);
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    api.getHostInfo().then(setHostInfo).catch(() => {});
    loadDirectory();
  }, [loadDirectory]);

  useEffect(() => {
    if (bindProjectId === "" && projects.length > 0) {
      setBindProjectId(projects[0].id);
    }
  }, [projects, bindProjectId]);

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = domainQuery.trim();
    if (!cleaned) return;
    setLookingUp(true);
    setLookupError(null);
    setBindMessage(null);
    try {
      const res = await api.lookupDomain(cleaned);
      setLookupResult(res);
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : "Lookup failed");
    } finally {
      setLookingUp(false);
    }
  };

  const handleBindDomain = async () => {
    if (!lookupResult || !lookupResult.valid || bindProjectId === "") return;
    setBindMessage(null);
    try {
      await api.addDomain(Number(bindProjectId), lookupResult.domain);
      setBindMessage({
        type: "ok",
        text: `Bound ${lookupResult.domain}. Open the project's Domains tab to copy DNS records and verify.`,
      });
      await loadDirectory(dirSearch);
    } catch (err) {
      setBindMessage({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to bind domain",
      });
    }
  };

  const copyText = (val: string) => {
    navigator.clipboard.writeText(val).catch(() => {});
    setCopiedUrl(val);
    setTimeout(() => setCopiedUrl(null), 1500);
  };

  return (
    <div className="space-y-6">
      {/* Public Origin & Search Engine Indexing Strip */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Public Host & Search Engine Discovery
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Every running project gets an instant public HTTPS URL and is listed in the live
              sitemap for search engine crawlers.
            </p>
          </div>
          {hostInfo && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <a
                href="/sitemap.xml"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 px-3 py-1.5 font-mono text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md"
              >
                /sitemap.xml
                <ExternalLink className="w-3 h-3" />
              </a>
              <a
                href="/robots.txt"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 px-3 py-1.5 font-mono text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md"
              >
                /robots.txt
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          )}
        </div>

        {hostInfo && (
          <div className="space-y-3 pt-2 border-t border-slate-100 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 border border-slate-200 rounded-md">
                <span className="text-slate-500">CNAME Target</span>
                <button
                  type="button"
                  onClick={() => copyText(hostInfo.hostname)}
                  className="inline-flex items-center gap-1.5 font-mono text-slate-900 hover:text-blue-600 truncate"
                >
                  <span className="truncate">{hostInfo.hostname}</span>
                  {copiedUrl === hostInfo.hostname ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  )}
                </button>
              </div>
              <div className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 border border-slate-200 rounded-md">
                <span className="text-slate-500">ROVAN_ROOT_DOMAIN</span>
                <span className="font-mono text-slate-800 truncate">
                  {hostInfo.rovan_root_domain || "Unset (using preview URLs)"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 border border-slate-200 rounded-md">
                <span className="text-slate-500">Server Origin</span>
                <a
                  href={hostInfo.origin}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-blue-600 hover:underline truncate"
                >
                  <span className="truncate">{hostInfo.origin}</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
              </div>
            </div>
            <p className="text-[11px] text-slate-500">{hostInfo.routing_note}</p>
          </div>
        )}
      </section>

      {/* Real Domain Availability & Live DNS Lookup */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Domain Availability & Live DNS Lookup
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Queries real ICANN RDAP records and public DNS servers to check availability, registrar
            ownership, and DNS routing.
          </p>
        </div>

        <form onSubmit={handleLookup} className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Globe className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={domainQuery}
              onChange={(e) => setDomainQuery(e.target.value)}
              placeholder="Enter domain name (e.g. mybrand.com or app.mysite.dev)"
              className="w-full pl-9 pr-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-slate-400"
            />
          </div>
          <button
            type="submit"
            disabled={lookingUp}
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            {lookingUp ? "Checking DNS & RDAP..." : "Check Domain"}
          </button>
        </form>

        {lookupError && (
          <div className="px-3 py-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
            {lookupError}
          </div>
        )}

        {lookupResult && (
          <div className="border border-slate-200 rounded-lg p-4 space-y-4 bg-slate-50/50">
            {!lookupResult.valid ? (
              <div className="text-xs text-red-700">
                Invalid domain name format. Enter a valid domain such as{" "}
                <span className="font-mono">mysite.com</span>.
              </div>
            ) : (
              <>
                <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-mono font-semibold text-slate-900">
                        {lookupResult.domain}
                      </span>
                      <span className="text-slate-300">·</span>
                      <span
                        className={`text-xs font-semibold capitalize ${
                          lookupResult.rdap.status === "available"
                            ? "text-emerald-700"
                            : lookupResult.rdap.status === "registered"
                            ? "text-slate-700"
                            : "text-amber-700"
                        }`}
                      >
                        {lookupResult.rdap.status === "available"
                          ? "Available to Register"
                          : lookupResult.rdap.status === "registered"
                          ? "Registered Domain"
                          : "RDAP Unconfirmed"}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 mt-1">
                      {lookupResult.rdap.registrar && (
                        <span>Registrar: {lookupResult.rdap.registrar} · </span>
                      )}
                      <span>
                        {lookupResult.pointsToThisServer
                          ? `DNS resolves to ${lookupResult.targetHost}`
                          : `Does not point to ${lookupResult.targetHost} yet`}
                      </span>
                    </div>
                  </div>

                  {projects.length > 0 && (
                    <div className="flex items-center gap-2 shrink-0">
                      <select
                        value={bindProjectId}
                        onChange={(e) => setBindProjectId(Number(e.target.value))}
                        className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md"
                      >
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={handleBindDomain}
                        className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap shrink-0"
                      >
                        Bind to Site
                      </button>
                    </div>
                  )}
                </div>

                {bindMessage && (
                  <div
                    className={`px-3 py-2 text-xs rounded-md border ${
                      bindMessage.type === "ok"
                        ? "text-emerald-700 bg-emerald-50 border-emerald-200"
                        : "text-red-700 bg-red-50 border-red-200"
                    }`}
                  >
                    {bindMessage.text}
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="bg-white border border-slate-200 rounded-md p-3 space-y-1.5">
                    <div className="font-semibold text-slate-700">Live Public DNS Records</div>
                    <div className="font-mono text-slate-600 space-y-1">
                      <div>A: {lookupResult.dns.a.join(", ") || "—"}</div>
                      <div>AAAA: {lookupResult.dns.aaaa.join(", ") || "—"}</div>
                      <div>CNAME: {lookupResult.dns.cname.join(", ") || "—"}</div>
                      <div>NS: {lookupResult.dns.ns.join(", ") || "—"}</div>
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-md p-3 space-y-1.5">
                    <div className="font-semibold text-slate-700">
                      {lookupResult.rdap.status === "available"
                        ? "How to Take This Domain Live"
                        : "To Connect This Domain to Your Site"}
                    </div>
                    <p className="text-slate-600 leading-relaxed">
                      {lookupResult.rdap.status === "available"
                        ? `Register ${lookupResult.domain} at any registrar (Cloudflare, Namecheap, Porkbun), then add a CNAME record pointing to ${lookupResult.targetHost} and bind it above.`
                        : `If you own ${lookupResult.domain}, bind it to a site above and point its DNS CNAME record to ${lookupResult.targetHost} (or map it in Cloud Run / Cloudflare).`}
                    </p>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </section>

      {/* Searchable Live Public Sites Directory */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Live Online Directory & Search Index
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Search active public websites and custom domains hosted on this server.
            </p>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={dirSearch}
              onChange={(e) => {
                setDirSearch(e.target.value);
                loadDirectory(e.target.value);
              }}
              placeholder="Search live sites or domains..."
              className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white"
            />
          </div>
        </div>

        {!directory || directory.sites.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No running indexable websites matched your search.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {directory.sites.map((site) => (
              <div
                key={site.id}
                className="p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3 hover:bg-slate-50/70"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectProject(site.id)}
                      className="text-sm font-semibold text-slate-900 hover:text-blue-600 text-left"
                    >
                      {site.name}
                    </button>
                    <span className="text-slate-300">·</span>
                    <span className="text-xs font-mono text-slate-500">{site.runtime}</span>
                  </div>
                  {site.description && (
                    <p className="text-xs text-slate-600">{site.description}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono">
                    <a
                      href={site.public_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-blue-600 hover:underline"
                    >
                      {site.public_url}
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    {site.domains.map((d) => (
                      <span
                        key={d.domain}
                        className={d.verified ? "text-emerald-700" : "text-slate-500"}
                      >
                        {d.domain} ({d.verified ? "DNS Verified" : "Pending DNS"})
                      </span>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => copyText(site.public_url)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
                  >
                    {copiedUrl === site.public_url ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-600" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        Copy URL
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectProject(site.id)}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md"
                  >
                    Manage
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
