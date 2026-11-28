CREATE TABLE "BrokerImportRecord" (
  "accountId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "orderId" TEXT,
  "cashReference" TEXT NOT NULL,
  "details" JSONB NOT NULL,
  CONSTRAINT "BrokerImportRecord_pkey" PRIMARY KEY ("accountId", "userId", "key"),
  CONSTRAINT "BrokerImportRecord_accountId_userId_fkey" FOREIGN KEY ("accountId", "userId") REFERENCES "Account"("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
);
