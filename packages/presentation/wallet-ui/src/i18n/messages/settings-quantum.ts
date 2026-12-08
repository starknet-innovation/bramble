/**
 * Settings > Quantum protection (issue 1140): turning protection on for this
 * wallet's own accounts, the scheme choice, and the refusal for imported
 * Argent and Braavos accounts. The scheme hint names the STRK to keep, not
 * the average fee: the node checks the balance against the maximum fee bound,
 * which for a protected account adds the validation gas at 1.5x the gas price
 * (Sepolia: SLH-DSA charged about 0.9 STRK with a bound up to about 1.7,
 * Falcon about 1.5 with a bound up to about 2.8). Rounded up; the reviewed fee
 * on the approval card is the binding one.
 */
import type { Catalog } from "@bramble/core/i18n";

const en = {
  "settings.quantum.cancel": "Cancel",
  "settings.quantum.confirm": "Turn on",
  "settings.quantum.create": "Create protected account",
  "settings.quantum.created": "Protected account created",
  "settings.quantum.feeFalcon": "Leave at least 3 STRK for the network fee",
  "settings.quantum.feeSlh": "Leave at least 2 STRK for the network fee",
  "settings.quantum.hashBased": "Hash-based (SLH-DSA)",
  "settings.quantum.hint":
    "Every transaction from this account will also need a post-quantum key. Same address; balances, positions and approvals stay.",
  "settings.quantum.importedHint":
    "Accounts imported from Argent or Braavos can't turn this on. Create a protected account and send your funds there.",
  "settings.quantum.lattice": "Lattice-based (Falcon-512)",
  "settings.quantum.newHint":
    "Every transaction from the new account will also need a post-quantum key.",
  "settings.quantum.on": "On · {scheme}",
  "settings.quantum.schemeLabel": "Protection type",
  "settings.quantum.signing": "Signing. This takes a few seconds.",
  "settings.quantum.submitted": "Waiting for the network to confirm.",
  "settings.quantum.title": "Quantum protection",
  "settings.quantum.turnOn": "Turn on",
  "settings.quantum.turnedOn": "Quantum protection is on",
  "settings.quantum.unavailable": "Not available on this network yet.",
  "settings.quantum.unknown": "Status unknown. Check this account's activity before trying again.",
} as const;

/** English and Simplified Chinese Quantum protection copy. */
export const settingsQuantumMessages = {
  en,
  "zh-Hans": {
    "settings.quantum.cancel": "取消",
    "settings.quantum.confirm": "开启",
    "settings.quantum.create": "创建受保护账户",
    "settings.quantum.created": "已创建受保护账户",
    "settings.quantum.feeFalcon": "至少留出 3 STRK 支付网络费",
    "settings.quantum.feeSlh": "至少留出 2 STRK 支付网络费",
    "settings.quantum.hashBased": "基于哈希（SLH-DSA）",
    "settings.quantum.hint":
      "此账户的每笔交易还将需要一个抗量子密钥。地址不变；余额、仓位和授权都会保留。",
    "settings.quantum.importedHint":
      "从 Argent 或 Braavos 导入的账户无法开启此功能。请创建一个受保护账户，并把资金转过去。",
    "settings.quantum.lattice": "基于格（Falcon-512）",
    "settings.quantum.newHint": "新账户的每笔交易还将需要一个抗量子密钥。",
    "settings.quantum.on": "已开启 · {scheme}",
    "settings.quantum.schemeLabel": "保护类型",
    "settings.quantum.signing": "正在签名，需要几秒钟。",
    "settings.quantum.submitted": "正在等待网络确认。",
    "settings.quantum.title": "抗量子保护",
    "settings.quantum.turnOn": "开启",
    "settings.quantum.turnedOn": "抗量子保护已开启",
    "settings.quantum.unavailable": "此网络暂不可用。",
    "settings.quantum.unknown": "状态未知。请先查看此账户的活动记录，再决定是否重试。",
  } satisfies Catalog<keyof typeof en>,
};
