export type Category = "Social" | "Shopping" | "Entertainment" | "Productivity" | "Other";

export type Account = {
  id: string;
  name: string;
  domain: string;
  category: Category;
  color: string;
  letter: string;
  sources: ("mailbox" | "breach" | "import")[];
  evidence: string;
  exposure?: { title: string; date: string; dataClasses: string[] };
};

export type SourceStatus = {
  id: "mailbox" | "breach";
  name: string;
  status: "complete" | "not-connected" | "expired" | "unavailable" | "error";
  message: string;
};

export type BreachProvider = "hibp" | "xposedornot";

export type DiscoveryResult = {
  accounts: Account[];
  sources: SourceStatus[];
  /** Which breach source actually answered for this scan, if any. */
  breachProvider?: BreachProvider | null;
  scannedAt: string;
};
