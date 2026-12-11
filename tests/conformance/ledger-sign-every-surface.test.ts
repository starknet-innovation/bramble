/**
 * A parked Ledger sign never waits unseen (issue 1135).
 *
 * The background parks a Ledger signature and waits up to five minutes for a
 * wallet page to drive the device. v0.10.6 stopped the toolbar popup from
 * driving it (Sherlock 227) and left it saying nothing, so a send from the
 * popup read "Waiting for your Ledger" while the device was never asked.
 *
 * The invariant, for every page the extension boots the wallet UI in: with a
 * request parked, the page shows it, and its forward control either reaches
 * the device or moves the request to a surface that can. The pages are read
 * from `apps/extension/public`, so a new surface is checked without editing
 * this file.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { ledgerAccountPath } from "@bramble/wallet-model/ledger-path";
import type {
  LedgerSignRequestSummary,
  WalletStatus,
} from "../../packages/presentation/wallet-ui/src/popup/responses/responses";
import { createLedgerSignRuntime } from "../../packages/presentation/wallet-ui/src/sidepanel/journeys/ledger/sign-runtime";
import type { LedgerConnector } from "../../packages/presentation/wallet-ui/src/sidepanel/journeys/ledger/sign-session";
import {
  registerDom,
  unregisterDom,
} from "../../packages/presentation/wallet-ui/tests/support/groups-harness";

const PUBLIC = join(import.meta.dir, "../../apps/extension/public");
const WALLET_UI_SCRIPT = /<script[^>]*src="\.\/sidepanel\/index\.js"/;
const BODY_CLASS = /<body(?:\s+class="([^"]*)")?\s*>/;

type Surface = { readonly bodyClass: string; readonly page: string };

/** Every extension page that boots the wallet UI, with the body class it boots under. */
const walletSurfaces = async (): Promise<readonly Surface[]> => {
  const pages = (await readdir(PUBLIC)).filter((name) => name.endsWith(".html")).sort();
  const surfaces: Surface[] = [];
  for (const page of pages) {
    const html = await readFile(join(PUBLIC, page), "utf8");
    if (!WALLET_UI_SCRIPT.test(html)) continue;
    const body = BODY_CLASS.exec(html);
    if (!body) throw new Error(`${page}: no <body> tag this test can read`);
    surfaces.push({ bodyClass: body[1] ?? "", page });
  }
  return surfaces;
};

const PARKED: LedgerSignRequestSummary = {
  accountId: "SN_MAIN:0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcde",
  id: "ledger-sign-1",
  messageHash: "0x1111aaaa",
  path: ledgerAccountPath(0),
  publicKeyX: "0xabc",
};

const STATUS: WalletStatus = {
  accountCount: 0,
  accounts: [],
  activeAccountId: null,
  hasVault: true,
  locked: false,
  network: "Starknet Mainnet",
  networkId: "SN_MAIN",
  networks: [{ id: "SN_MAIN", name: "Starknet Mainnet" }],
  ready: true,
};

// Controls that only take the prompt away; none of them is a way forward.
const DISMISSING = "[data-ledger-cancel], [data-ledger-close], [data-ledger-onboard-cancel]";

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const bootOn = (surface: Surface) => {
  document.body.replaceChildren();
  document.body.className = surface.bodyClass;
  const mount = document.createElement("div");
  mount.hidden = true;
  document.body.append(mount);
  const seen = { device: 0, switches: 0 };
  // No device is granted yet: a surface that drives the device asks for one.
  const connector: LedgerConnector = {
    openConnected: () => {
      seen.device += 1;
      return Promise.resolve(null);
    },
    // Asking is what counts here; no device answers.
    request: () => {
      seen.device += 1;
      return Promise.reject(new Error("no device in this test"));
    },
  };
  const runtime = createLedgerSignRuntime({
    connector,
    mount,
    status: () => STATUS,
    switchToSidePanel: () => {
      seen.switches += 1;
      return Promise.resolve();
    },
    wallet: {
      completeLedgerSign: () => Promise.resolve(),
      loadLedgerSignPending: () => Promise.resolve([PARKED]),
    },
  });
  return { mount, runtime, seen };
};

beforeAll(registerDom);
afterAll(unregisterDom);

describe("a parked Ledger sign on every wallet surface (issue 1135)", () => {
  test("the extension's wallet pages are all found, the popup and side panel included", async () => {
    const pages = (await walletSurfaces()).map((surface) => surface.page);
    // A parse that found nothing would make the check below pass vacuously.
    expect(pages).toContain("popup.html");
    expect(pages).toContain("sidepanel.html");
  });

  test("each surface shows the request and offers a way forward", async () => {
    const surfaces = await walletSurfaces();
    for (const surface of surfaces) {
      const { mount, runtime, seen } = bootOn(surface);

      await runtime.poll();
      await settle();

      const where = `${surface.page} (body class "${surface.bodyClass}")`;
      expect({ where, shown: !mount.hidden }).toEqual({ where, shown: true });
      const forward = [...mount.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => !button.matches(DISMISSING) && !button.hasAttribute("data-copy"),
      );
      expect({ where, forward: forward !== undefined }).toEqual({ where, forward: true });

      forward?.click();
      await settle();

      // Forward means the device was asked, or the request moved to a surface
      // that asks it. Waiting on a device nothing will reach is neither.
      expect({ where, movesOn: seen.device > 0 || seen.switches > 0 }).toEqual({
        where,
        movesOn: true,
      });
      runtime.dismiss();
    }
  });
});
