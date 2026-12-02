// Docker healthcheck for the single-node MongoDB replica set.
// 1. Initiates the replica set on first run (idempotent).
// 2. Reports healthy only once this node is a writable PRIMARY — transactions need it.
const host = process.env.MONGO_RS_HOST || 'mongo:27017';
try {
  rs.status();
} catch (e) {
  if (e.codeName === 'NotYetInitialized' || /no replset config/i.test(String(e.message))) {
    rs.initiate({ _id: 'rs0', members: [{ _id: 0, host }] });
  } else {
    throw e;
  }
}
if (!db.hello().isWritablePrimary) {
  quit(1);
}
