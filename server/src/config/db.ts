import mongoose from "mongoose";
import { env } from "./env";

export async function connectDB(): Promise<typeof mongoose> {
  mongoose.set("strictQuery", true);
  const uri = new URL(env.mongoUri);
  // Local Docker publishes MongoDB on localhost, while the replica set advertises
  // its container DNS name (`mongodb`). Keep local Node dev connected to the
  // published seed instead of following that container-only address. Transactions
  // still run on the replica-set primary; production keeps normal discovery.
  if (!env.isProd && ["localhost", "127.0.0.1", "::1"].includes(uri.hostname) && !uri.searchParams.has("replicaSet")) {
    uri.searchParams.set("directConnection", "true");
  }
  const conn = await mongoose.connect(uri.toString());
  // eslint-disable-next-line no-console
  console.log(`✓ MongoDB connected: ${conn.connection.host}/${conn.connection.name}`);
  return conn;
}
