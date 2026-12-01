/**
 * The "Account names" section of the manage-accounts flow: every visible account
 * on the current network with its name as an editable field, rather than one form
 * for whichever account happens to be active. The placeholder is the generated
 * nickname the wallet falls back to, so an unnamed account shows the name it is
 * known by everywhere else instead of an empty box. Hidden accounts are not named
 * here; they live in the "Hidden accounts" section, which is also where they come
 * back from.
 *
 * Pure template. Each row is its own form keyed by account id
 * (`data-account-name-form`), which is what ./settings-ui.ts binds and what
 * lets a repaint restore a half-typed name into the right row. Multisigs on
 * this network get the same row (`data-multisig-name-form`); their name lives
 * on the multisig record, so ./multisig-name-ui.ts saves it separately. Folder
 * membership is shown, not edited here; the Groups accordion below owns
 * that. Multisigs are not filed in folders and cannot be hidden from here.
 */

import { escapeHtml } from "@bramble/core/html";
import { MULTISIG_LIMITS } from "@bramble/multisig/chain";
import type { ArgentMultisigRecord } from "@bramble/multisig/repository";
import type { AccountGroups } from "@bramble/settings/groups";
import type { WalletPreferences } from "@bramble/settings/preferences";
import { button } from "@bramble/ui-kit/controls";
import { textField } from "@bramble/ui-kit/fields";
import { menuRow } from "@bramble/ui-kit/navigation";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import { addressLabel, addressText } from "@bramble/wallet-model/networks";
import { t, th } from "../../../i18n/messages";
import type { WalletStatus } from "../../../popup/responses/responses";
import {
  accountAvatar,
  accountDisplayName,
  friendlyAccountName,
  inlineCopyButton,
  noAccountEmpty,
} from "../../shared/parts";
import { accountGroupsLine } from "./group-controls";

// The bound `isLabel` enforces in the preferences store
// (foundation/wallet-model/preferences). Held here so the field stops the user
// at the same place the write would reject them, rather than after a round trip.
const NAME_MAXLENGTH = 64;

const accountNameRow = (
  stored: AccountRef,
  preferences: WalletPreferences | null,
  groups: AccountGroups,
): string => {
  const generated = friendlyAccountName(stored.address);
  const memberGroups = groups.filter((group) => group.accountIds.includes(stored.id));
  return `<form class="account-name-row" data-account-name-form="${escapeHtml(stored.id)}">
    <span class="option-avatar">${accountAvatar(stored.address)}</span>
    <div class="account-name-copy">
      ${textField({
        attributes: { "data-account-name": stored.id },
        autocomplete: "off",
        label: t("settings.account.nameFor", { name: generated }),
        labelHidden: true,
        maxlength: NAME_MAXLENGTH,
        name: "label",
        placeholder: generated,
        value: preferences?.accountLabels?.[stored.id] ?? "",
      })}
      <span class="account-name-meta">
        <code title="${escapeHtml(addressText(stored.address))}">${escapeHtml(addressLabel(stored.address))}</code>
        ${inlineCopyButton(addressText(stored.address), t("settings.account.copyAddress", { name: generated }))}
        ${accountGroupsLine(memberGroups)}
      </span>
    </div>
    <span class="account-name-actions">
      ${button({
        // Hiding is the reversible way to take an account out of the way, so the
        // row offers it directly. The account keeps its keys and its grants and
        // comes back from the "Hidden accounts" section below.
        attributes: {
          "aria-label": t("settings.account.hideNamed", { name: generated }),
          "data-hide-account": stored.id,
        },
        icon: "eyeOff",
        label: t("settings.account.hide"),
        size: "small",
        type: "button",
        variant: "ghost",
      })}
      ${button({
        // One "Save" per row reads as a list of identical controls to a screen
        // reader, so each carries the account it saves. The accessible name still
        // starts with the visible word, which is what voice control matches on.
        attributes: { "aria-label": t("settings.account.saveNameFor", { name: generated }) },
        icon: "check",
        label: t("settings.account.save"),
        size: "small",
        type: "submit",
        variant: "secondary",
      })}
    </span>
  </form>`;
};

const multisigNameRow = (record: ArgentMultisigRecord): string => {
  // The placeholder is the name the drawer and header already use. The short
  // address keeps two unnamed multisigs distinct to a screen reader.
  const unnamed = t("shell.header.multisigAccount");
  const accessible = `${unnamed} ${addressLabel(record.address)}`;
  return `<form class="account-name-row" data-multisig-name-form="${escapeHtml(record.id)}">
    <span class="option-avatar">${accountAvatar(record.address)}</span>
    <div class="account-name-copy">
      ${textField({
        attributes: { "data-multisig-name": record.id },
        autocomplete: "off",
        label: t("settings.account.nameFor", { name: accessible }),
        labelHidden: true,
        maxlength: MULTISIG_LIMITS.nameLength,
        name: "label",
        placeholder: unnamed,
        value: record.name ?? "",
      })}
      <span class="account-name-meta">
        <code title="${escapeHtml(addressText(record.address))}">${escapeHtml(addressLabel(record.address))}</code>
        ${inlineCopyButton(addressText(record.address), t("settings.account.copyAddress", { name: accessible }))}
        <span>${th("shell.drawer.multisig")}</span>
      </span>
    </div>
    <span class="account-name-actions">
      ${button({
        attributes: { "aria-label": t("settings.account.saveNameFor", { name: accessible }) },
        icon: "check",
        label: t("settings.account.save"),
        size: "small",
        type: "submit",
        variant: "secondary",
      })}
    </span>
  </form>`;
};

/**
 * Renders the account-names section: one editable name per visible account on
 * the active network, then each multisig on that network, then "Add account".
 * An empty name clears the stored label. An account falls back to its generated
 * nickname and a multisig to "Multisig account", which is what the field shows
 * as its placeholder. Other networks are not listed: this section names what
 * the current network shows.
 */
export const accountNamesSection = (
  status: WalletStatus,
  preferences: WalletPreferences | null,
  groups: AccountGroups,
  multisigs: readonly ArgentMultisigRecord[] = [],
): string => {
  const hidden = new Set(preferences?.hiddenAccountIds ?? []);
  const networkAccounts = status.accounts.filter(
    (stored) => stored.networkId === status.networkId && !hidden.has(stored.id),
  );
  const networkMultisigs = multisigs.filter((record) => record.networkId === status.networkId);
  const rows = [
    ...networkAccounts.map((stored) => accountNameRow(stored, preferences, groups)),
    ...networkMultisigs.map((record) => multisigNameRow(record)),
  ];
  return `<section class="section">
    <p class="eyebrow">${th("settings.account.namesTitle")}</p>
    <p class="hint">${th("settings.account.namesHint")}</p>
    ${
      rows.length === 0
        ? noAccountEmpty(status)
        : `<div class="account-name-list">${rows.join("")}</div>`
    }
    ${menuRow({
      attributes: {
        id: "new-account",
        title: t("settings.account.addAccountTitle", { network: status.network }),
      },
      className: "row-action",
      icon: "plus",
      label: t("settings.account.addAccount"),
    })}
    <p id="label-result" role="status"></p>
    <p id="new-account-result" role="status"></p>
    <p id="account-visibility-result" role="status"></p>
  </section>`;
};

/**
 * Renders the "Hidden accounts" section: every account on the active network the
 * user has hidden, with the control that brings it back. Kept on the manage
 * screen beside "Account names" so hiding and restoring are the same trip. The
 * section renders nothing when no account is hidden, so a wallet that never used
 * the feature is unchanged.
 */
export const hiddenAccountsSection = (
  status: WalletStatus,
  preferences: WalletPreferences | null,
): string => {
  const hidden = new Set(preferences?.hiddenAccountIds ?? []);
  const hiddenAccounts = status.accounts.filter(
    (stored) => stored.networkId === status.networkId && hidden.has(stored.id),
  );
  if (hiddenAccounts.length === 0) {
    return "";
  }
  return `<section class="section">
    <p class="eyebrow">${th("settings.account.hiddenTitle")}</p>
    <p class="hint">${th("settings.account.hiddenHint")}</p>
    <div class="account-name-list">
      ${hiddenAccounts
        .map((stored) => {
          const generated = friendlyAccountName(stored.address);
          return `<div class="account-name-row">
            <span class="option-avatar">${accountAvatar(stored.address)}</span>
            <div class="account-name-copy">
              <strong>${escapeHtml(accountDisplayName(stored, preferences))}</strong>
              <span class="account-name-meta">
                <code title="${escapeHtml(addressText(stored.address))}">${escapeHtml(addressLabel(stored.address))}</code>
              </span>
            </div>
            <span class="account-name-actions">
              ${button({
                attributes: {
                  "aria-label": t("settings.account.showNamed", { name: generated }),
                  "data-reveal-account": stored.id,
                },
                icon: "eye",
                label: t("settings.account.show"),
                size: "small",
                type: "button",
                variant: "secondary",
              })}
            </span>
          </div>`;
        })
        .join("")}
    </div>
  </section>`;
};
