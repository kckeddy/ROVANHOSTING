/**
 * Powered by ROVAN — Cobalt-blue & metallic responsive emblem injector.
 * Non-destructive: injected only at HTTP response time when poweredByRovan === true.
 * Setting poweredByRovan = false omits it completely without altering customer HTML/footer files.
 */

const BADGE_MARKER = 'id="rovan-powered-emblem"';

export function renderPoweredByRovanHtml(): string {
  return `
<!-- Powered by ROVAN Hosting Emblem -->
<aside id="rovan-powered-emblem" aria-label="Powered by ROVAN Hosting">
  <style>
    #rovan-powered-emblem {
      all: initial;
      display: block;
      width: 100%;
      box-sizing: border-box;
      padding: 14px 16px;
      margin-top: 24px;
      border-top: 1px solid rgba(148, 163, 184, 0.25);
      background: linear-gradient(180deg, rgba(248, 250, 252, 0.92), rgba(241, 245, 249, 0.96));
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    #rovan-powered-emblem .rovan-inner {
      max-width: 1120px;
      margin: 0 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    #rovan-powered-emblem .rovan-badge {
      display: inline-flex;
      align-items: center;
      gap: 9px;
      padding: 7px 14px;
      border-radius: 8px;
      background: linear-gradient(135deg, #0f172a 0%, #1e3a8a 52%, #1d4ed8 100%);
      border: 1px solid rgba(203, 213, 225, 0.45);
      box-shadow: 0 2px 10px rgba(29, 78, 216, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.22);
      color: #f8fafc;
      text-decoration: none;
      font-size: 12px;
      line-height: 1.2;
      letter-spacing: 0.01em;
      transition: transform 180ms ease, box-shadow 180ms ease, border-color 180ms ease;
    }
    #rovan-powered-emblem .rovan-badge:hover {
      transform: translateY(-1px);
      box-shadow: 0 4px 16px rgba(29, 78, 216, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.32);
      border-color: rgba(226, 232, 240, 0.75);
    }
    #rovan-powered-emblem .rovan-badge:focus-visible {
      outline: 2px solid #2563eb;
      outline-offset: 2px;
    }
    #rovan-powered-emblem .rovan-label {
      color: #cbd5e1;
      font-weight: 500;
    }
    #rovan-powered-emblem .rovan-brand {
      font-weight: 700;
      letter-spacing: 0.08em;
      background: linear-gradient(180deg, #ffffff 0%, #cbd5e1 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      color: #ffffff;
    }
    @media (max-width: 480px) {
      #rovan-powered-emblem {
        padding: 12px;
      }
      #rovan-powered-emblem .rovan-badge {
        font-size: 11px;
        padding: 6px 12px;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      #rovan-powered-emblem .rovan-badge {
        transition: none;
      }
      #rovan-powered-emblem .rovan-badge:hover {
        transform: none;
      }
    }
  </style>
  <div class="rovan-inner">
    <span class="rovan-badge" role="note">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="rovan-cobalt-grad" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#60A5FA" />
            <stop offset="55%" stop-color="#2563EB" />
            <stop offset="100%" stop-color="#1E3A8A" />
          </linearGradient>
          <linearGradient id="rovan-metal-grad" x1="6" y1="5" x2="18" y2="19" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#F8FAFC" />
            <stop offset="50%" stop-color="#CBD5E1" />
            <stop offset="100%" stop-color="#94A3B8" />
          </linearGradient>
        </defs>
        <path d="M12 2L20 6V12.5C20 17.2 16.6 20.9 12 22C7.4 20.9 4 17.2 4 12.5V6L12 2Z" fill="url(#rovan-cobalt-grad)" stroke="url(#rovan-metal-grad)" stroke-width="1.4" />
        <path d="M9 15V8.5H12.7C14.1 8.5 15 9.3 15 10.6C15 11.6 14.4 12.3 13.4 12.6L15.3 15H13.4L11.8 12.8H10.6V15H9ZM10.6 11.5H12.4C13.1 11.5 13.4 11.2 13.4 10.6C13.4 10.1 13.1 9.8 12.4 9.8H10.6V11.5Z" fill="url(#rovan-metal-grad)" />
      </svg>
      <span class="rovan-label">Powered by</span>
      <span class="rovan-brand">ROVAN</span>
    </span>
  </div>
</aside>`;
}

export function injectPoweredByRovan(html: string): string {
  if (html.includes(BADGE_MARKER)) {
    return html;
  }
  const snippet = renderPoweredByRovanHtml();
  const bodyCloseIdx = html.toLowerCase().lastIndexOf("</body>");
  if (bodyCloseIdx !== -1) {
    return `${html.slice(0, bodyCloseIdx)}${snippet}\n${html.slice(bodyCloseIdx)}`;
  }
  return `${html}\n${snippet}`;
}
