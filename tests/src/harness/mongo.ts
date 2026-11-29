import { MongoMemoryReplSet, MongoMemoryServer } from "mongodb-memory-server";

export interface MongoHandle {
  uri: string;
  stop: () => Promise<void>;
}

/**
 * Start a throwaway, transaction-capable MongoDB replica set for the test run. Uses it by
 * default; if TEST_MONGO_URI is set (e.g. a docker/local Mongo, handy when the
 * mongod binary download is blocked) we use that instead and leave it running.
 */
export async function startMongo(): Promise<MongoHandle> {
  const override = process.env.TEST_MONGO_URI;
  if (override) {
    return { uri: override, stop: async () => {} };
  }
  if (process.env.TEST_MONGO_MODE === "standalone") {
    const standalone = await MongoMemoryServer.create();
    return {
      uri: standalone.getUri("coincompass_test"),
      stop: () => standalone.stop(),
    };
  }
  const mem = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const localUri = new URL(mem.getUri("coincompass_test"));
  // Mirror a local dev server using the single published localhost seed. This
  // guards that direct connection mode still executes replica-set transactions.
  localUri.searchParams.delete("replicaSet");
  localUri.searchParams.set("directConnection", "true");
  return {
    uri: localUri.toString(),
    stop: () => mem.stop(),
  };
}
