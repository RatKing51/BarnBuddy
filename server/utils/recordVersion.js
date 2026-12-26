// Call after locking the row in the transaction that will change it. A
// competing save then sees the version that actually committed.
function checkRecordVersion(row, expected, label) {
  if (!row) throw Object.assign(new Error(`${label} not found.`), { status: 404 });
  // Older clients do not yet send a version.
  if (expected !== undefined && row.record_version !== expected) {
    throw Object.assign(new Error(`${label} changed in another session. Copy your edits and reload the saved data before trying again.`), {
      status: 409, code: "STALE_RECORD",
    });
  }
}

module.exports = { checkRecordVersion };
