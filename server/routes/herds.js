const express = require("express");
const pool = require("../data-source");
const authMiddleware = require("../middleware/authMiddleware");
const withTransaction = require("../utils/withTransaction");
const { checkRecordVersion } = require("../utils/recordVersion");
const { sendRouteError } = require("../utils/routeErrors");

async function lockHerd(client, req) {
    const result = await client.query(
        "SELECT record_version FROM herds WHERE id=$1 AND user_id=$2 FOR UPDATE",
        [req.params.id, req.user.id]
    );
    checkRecordVersion(result.rows[0], req.body?.record_version, "Herd");
}

const router = express.Router();

function normalizeHerdInput(body = {}) {
    return {
        name: typeof body.name === "string" ? body.name.trim() : "",
        description: typeof body.description === "string" ? body.description.trim() : "",
        location: typeof body.location === "string" ? body.location.trim() : "",
    };
}

function validateHerdInput({ name, description, location }) {
    if (!name) return "Herd name is required.";
    if (name.length > 160 || description.length > 2_000 || location.length > 300) {
        return "One or more herd fields are too long.";
    }
    return "";
}

// Get all herds for a user
router.get("/", authMiddleware, async (req, res) => {
    try {
        const result = await pool.query(
            "SELECT * FROM herds WHERE user_id = $1 ORDER BY LOWER(name) ASC, id ASC",
            [req.user.id]
        );
        res.json(result.rows);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Failed to fetch herds" });
    }
});

// Get single herd by id
router.get("/:id", authMiddleware, async (req, res) => {
    const herdId = req.params.id;
    try {
        const result = await pool.query(
            "SELECT * FROM herds WHERE id = $1 AND user_id = $2",
            [herdId, req.user.id]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: "Herd not found" });
        }
        res.json(result.rows[0]);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to fetch herd" });
    }
});

// create a new herd
router.post("/", authMiddleware, async (req, res) => {
    const { name, description, location } = normalizeHerdInput(req.body);
    const validationError = validateHerdInput({ name, description, location });
    if (validationError) return res.status(400).json({ error: validationError });
    try {
        const result = await pool.query(
            "INSERT INTO herds (user_id, name, description, location) VALUES ($1, $2, $3, $4) RETURNING *",
            [req.user.id, name, description || "", location || ""]
        );

        res.status(201).json(result.rows[0]);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to create herd" });
    }
})

// Update herd
router.put("/:id", authMiddleware, async (req, res) => {
    const { name, description, location } = normalizeHerdInput(req.body);
    const validationError = validateHerdInput({ name, description, location });
    if (validationError) return res.status(400).json({ error: validationError });

    try {
        const result = await withTransaction(async client => {
            await lockHerd(client, req);
            return client.query(
                `UPDATE herds SET name=$1, description=$2, location=$3, record_version=record_version+1
                 WHERE id=$4 AND user_id=$5 RETURNING *`,
                [name, description, location, req.params.id, req.user.id]
            );
        });
        res.json(result.rows[0]);
    } catch (err) {
        sendRouteError(res, err, "Failed to update herd");
    }
});

// Delete a herd
router.delete("/:id", authMiddleware, async (req, res) => {
    try {
        const result = await withTransaction(async client => {
            await lockHerd(client, req);
            const params = [req.params.id, req.user.id];
            const moved = await client.query(
                "UPDATE animals SET herd_id=NULL, record_version=record_version+1 WHERE herd_id=$1 AND user_id=$2",
                params
            );
            const deleted = await client.query("DELETE FROM herds WHERE id=$1 AND user_id=$2 RETURNING *", params);
            return { herd: deleted.rows[0], unassignedAnimals: moved.rowCount };
        });
        res.json({ message: "Herd deleted successfully", ...result });
    } catch (error) {
        sendRouteError(res, error, "Failed to delete herd");
    }
});

module.exports = router;
