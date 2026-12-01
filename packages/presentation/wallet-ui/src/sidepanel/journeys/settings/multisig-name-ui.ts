/**
 * Bindings for the multisig rows in Manage accounts. Each form carries the
 * multisig it renames. An empty name clears the stored one, and the row falls
 * back to "Multisig account".
 */
import { t } from "../../../i18n/messages";
import { buttonBusy, errorDetails, errorLine, showToast } from "../../shared/dom";
import type { SettingsUiDeps } from "./settings-ui";

/**
 * What the multisig name rows need from the settings surface.
 */
export type MultisigNameUiDeps = Pick<SettingsUiDeps, "app" | "refresh" | "render"> & {
  readonly renameMultisig: (multisigId: string, name: string) => Promise<void>;
};

/**
 * Binds every multisig name form. The id comes from the row, so a submit never
 * renames whichever multisig happens to be selected.
 */
export const bindMultisigNames = (deps: MultisigNameUiDeps): void => {
  const result = deps.app?.querySelector<HTMLElement>("#label-result");
  deps.app?.querySelectorAll<HTMLFormElement>("[data-multisig-name-form]").forEach((form) => {
    const multisigId = form.dataset["multisigNameForm"];
    const submitButton = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!multisigId) {
        return;
      }
      const name = String(new FormData(form).get("label") ?? "").trim();
      buttonBusy(submitButton, true);
      void deps.renameMultisig(multisigId, name).then(
        async () => {
          showToast(
            name ? t("settings.account.nameSaved") : t("settings.account.nameCleared"),
            "success",
            form,
          );
          await deps.render(await deps.refresh());
        },
        (error: unknown) => {
          showToast(errorDetails(error, t("settings.account.nameUpdateFailed")), "error", form);
          if (result) {
            result.textContent = errorLine(error, t("settings.account.nameUpdateFailed"));
          }
          buttonBusy(submitButton, false);
        },
      );
    });
  });
};
