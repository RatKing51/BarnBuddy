const express = require("express");
const multer = require("multer");
const pool = require("../data-source");
const authMiddleware = require("../middleware/authMiddleware");
const { detectImageMimeType, supportedImageTypes } = require("../utils/imageFiles");
const { isBlank, normalizeDateOnly } = require("../utils/requestValues");
const { sendRouteError } = require("../utils/routeErrors");
const withTransaction = require("../utils/withTransaction");
const { checkRecordVersion } = require("../utils/recordVersion");
const {
  createAnimalImageKey,
  deleteObject,
  getSignedDownloadUrl,
  isR2Configured,
  uploadObject,
} = require("../services/r2Storage");

const router = express.Router();

const animalResponseColumns = `
  id, user_id, herd_id, name, species, sex, birthdate, age, comments, record_version,
  weight, behavior, tag_id, image_url, birth_weight, birth_notes,
  tracking_years, dam_id, sire_id, status, deceased_date, deceased_notes,
  created_at, image_mime_type,
  (image_key IS NOT NULL OR image_data IS NOT NULL) AS has_image,
  (
    SELECT CASE WHEN wr.weight = animals.weight THEN wr.unit END
    FROM weight_records wr
    WHERE wr.animal_id = animals.id AND wr.user_id = animals.user_id
    ORDER BY wr.recorded_date DESC, wr.created_at DESC, wr.id DESC
    LIMIT 1
  ) AS weight_unit
`;

const normalizeAnimalStatus = (status) => {
    if (status === "archived") return "archived";
    if (status === "deceased") return "deceased";
    return "active";
};

const isInactiveAnimalStatus = (status) => ["archived", "deceased"].includes(status);

async function getHerdCareSummaryData(userId, herdId, careWindowDays = 7) {
    const animalFilter =
        herdId === "unassigned"
            ? "a.herd_id IS NULL AND a.user_id = $1"
            : "a.herd_id = $2 AND a.user_id = $1";
    const params = herdId === "unassigned" ? [userId] : [userId, herdId];

    const animalResult = await pool.query(
        `SELECT a.id, a.status, a.deceased_date
         FROM animals a
         WHERE ${animalFilter}`,
        params
    );
    const animalIds = animalResult.rows.map((animal) => animal.id);

    if (animalIds.length === 0) {
        return {
            vaccinationsDue: 0,
            vaccinationsDueSoon: 0,
            upcomingVetVisits: 0,
            animalUrgencies: {},
            animalCare: {},
            careEvents: [],
        };
    }

    const vaccinationResult = await pool.query(
        `SELECT v.id, v.animal_id, v.next_due_date
         FROM vaccinations v
         JOIN animals a ON v.animal_id = a.id
         WHERE a.user_id = $1
           AND v.animal_id = ANY($2::int[])
           AND v.next_due_date IS NOT NULL`,
        [userId, animalIds]
    );

    const vetVisitResult = await pool.query(
        `SELECT vv.id, vv.animal_id,
                vv.visit_date,
                vv.follow_up_date,
                COALESCE(vv.completed, false) AS completed,
                COALESCE(vv.visit_completed, false) AS visit_completed,
                COALESCE(vv.follow_up_completed, false) AS follow_up_completed
         FROM vet_visits vv
         JOIN animals a ON vv.animal_id = a.id
         WHERE a.user_id = $1
           AND vv.animal_id = ANY($2::int[])`,
        [userId, animalIds]
    );

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const soonThreshold = new Date(today.getTime() + careWindowDays * 24 * 60 * 60 * 1000);
    const vetUpcomingThreshold = new Date(today.getTime() + 30 * 24 * 60 * 60 * 1000);
    const animalStates = new Map(
        animalResult.rows.map((animal) => [
            animal.id,
            {
                hasOverdue: false,
                hasSoon: false,
                vaccinations: 0,
                vet: 0,
                upcomingVet: 0,
                urgency: isInactiveAnimalStatus(animal.status) ? animal.status : "green",
            },
        ])
    );
    let vaccinationsDue = 0;
    let vaccinationsDueSoon = 0;
    let upcomingVetVisits = 0;
    const careEvents = [];

    const addCareEvent = (record, date, type) => {
        const status = date < today ? "overdue" : date.getTime() === today.getTime() ? "today" : "upcoming";
        careEvents.push({ id: record.id, animalId: record.animal_id, type, date: date.toLocaleDateString("sv-SE"), status });
    };

    const parseDate = (value) => {
        if (!value) return null;
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? null : date;
    };

    vaccinationResult.rows.forEach((vaccination) => {
        const state = animalStates.get(vaccination.animal_id);
        if (!state || state.urgency !== "green") return;

        const dueDate = parseDate(vaccination.next_due_date);
        if (!dueDate) return;

        if (dueDate <= soonThreshold) addCareEvent(vaccination, dueDate, "vaccination");
        if (dueDate < today) {
            state.hasOverdue = true;
            state.vaccinations += 1;
            vaccinationsDue += 1;
        } else if (dueDate <= soonThreshold) {
            state.hasSoon = true;
            state.vaccinations += 1;
            vaccinationsDue += 1;
            vaccinationsDueSoon += 1;
        }
    });

    vetVisitResult.rows.forEach((visit) => {
        const state = animalStates.get(visit.animal_id);
        if (!state || state.urgency !== "green") return;

        const visitDate = parseDate(visit.visit_date);
        const followUpDate = parseDate(visit.follow_up_date);
        const visitDone = visit.completed || visit.visit_completed;
        const followUpDone = visit.completed || visit.follow_up_completed;

        if (!visitDone && visitDate && visitDate <= vetUpcomingThreshold) addCareEvent(visit, visitDate, "visit");
        if (!followUpDone && followUpDate && followUpDate <= vetUpcomingThreshold) addCareEvent(visit, followUpDate, "follow-up");

        if (visitDate && visitDate < today && !visitDone) {
            state.hasOverdue = true;
            state.vet += 1;
        }

        if (followUpDate && followUpDate < today && !followUpDone) {
            state.hasOverdue = true;
            state.vet += 1;
        }

        if (!visitDone && visitDate && visitDate >= today && visitDate <= vetUpcomingThreshold) {
            upcomingVetVisits += 1;
            state.upcomingVet += 1;
            if (visitDate <= soonThreshold) {
                state.hasSoon = true;
                state.vet += 1;
            }
        }

        if (!followUpDone && followUpDate && followUpDate >= today && followUpDate <= vetUpcomingThreshold) {
            upcomingVetVisits += 1;
            state.upcomingVet += 1;
            if (followUpDate <= soonThreshold) {
                state.hasSoon = true;
                state.vet += 1;
            }
        }
    });

    const animalUrgencies = {};
    const animalCare = {};
    animalStates.forEach((state, animalId) => {
        animalUrgencies[animalId] =
            state.urgency !== "green" ? state.urgency : state.hasOverdue ? "red" : state.hasSoon ? "yellow" : "green";
        if (state.vaccinations || state.vet || state.upcomingVet) {
            animalCare[animalId] = { vaccinations: state.vaccinations, vet: state.vet, upcomingVet: state.upcomingVet };
        }
    });

    return {
        vaccinationsDue,
        vaccinationsDueSoon,
        upcomingVetVisits,
        animalUrgencies,
        animalCare,
        careEvents,
    };
}

function normalizeCareWindowDays(value) {
    return Math.max(1, Math.min(Number.parseInt(value, 10) || 7, 90));
}

function normalizeWeightUnit(unit) {
    const allowedUnits = ["lb", "kg"];
    return allowedUnits.includes(unit) ? unit : "lb";
}

function normalizeWeightValue(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return null;
    return number.toFixed(2);
}

function normalizeNullableInteger(value) {
    if (isBlank(value)) return null;
    const number = Number(value);
    return Number.isInteger(number) ? number : null;
}

function normalizeNullableId(value) {
    const number = normalizeNullableInteger(value);
    return number && number > 0 ? number : null;
}

function normalizeNullableDecimal(value) {
    if (isBlank(value)) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

async function ensureAnimalOwner(animalId, userId) {
    const result = await pool.query(
        "SELECT id FROM animals WHERE id = $1 AND user_id = $2",
        [animalId, userId]
    );

    return result.rows[0] || null;
}

async function validateAnimalRelationships(userId, { herdId, damId, sireId, currentAnimalId = null }) {
    if (damId && sireId && damId === sireId) {
        return "Dam and sire must be different animals.";
    }

    if (currentAnimalId && [damId, sireId].includes(Number(currentAnimalId))) {
        return "An animal cannot be its own parent.";
    }

    if (herdId) {
        const herd = await pool.query(
            "SELECT id FROM herds WHERE id = $1 AND user_id = $2",
            [herdId, userId]
        );
        if (!herd.rowCount) return "Selected herd was not found.";
    }

    const parentIds = [...new Set([damId, sireId].filter(Boolean))];
    if (parentIds.length) {
        const parents = await pool.query(
            "SELECT id FROM animals WHERE user_id = $1 AND id = ANY($2::int[])",
            [userId, parentIds]
        );
        if (parents.rowCount !== parentIds.length) return "One or more selected parents were not found.";
    }

    return "";
}

async function lockAnimal(client, req, expectedVersion) {
    const { rows } = await client.query(
        "SELECT record_version, image_key, image_url, dam_id, sire_id, weight FROM animals WHERE id=$1 AND user_id=$2 FOR UPDATE",
        [req.params.id, req.user.id]
    );
    checkRecordVersion(rows[0], expectedVersion, "Animal");
    return rows[0];
}

async function syncAnimalCurrentWeight(client, animalId, userId) {
    const latest = await client.query(
        `SELECT weight
         FROM weight_records
         WHERE animal_id = $1 AND user_id = $2
         ORDER BY recorded_date DESC, created_at DESC, id DESC
         LIMIT 1`,
        [animalId, userId]
    );

    const latestWeight = latest.rows[0]?.weight || null;
    const result = await client.query(
        `UPDATE animals
         SET weight = $1, record_version = record_version + 1
         WHERE id = $2 AND user_id = $3
         RETURNING ${animalResponseColumns}`,
        [latestWeight, animalId, userId]
    );

    return result.rows[0] || null;
}


// Serialize history changes per animal. The latest-weight query must run
// after the other transaction commits, on this same database connection.
async function changeWeightRecord(req, change) {
    return withTransaction(async client => {
        await lockAnimal(client, req);
        if (req.params.recordId) {
            const { rows } = await client.query(
                "SELECT record_version FROM weight_records WHERE id=$1 AND animal_id=$2 AND user_id=$3 FOR UPDATE",
                [req.params.recordId, req.params.id, req.user.id]
            );
            checkRecordVersion(rows[0], req.body?.record_version, "Weight record");
        }
        const result = await change(client);
        const animal = await syncAnimalCurrentWeight(client, req.params.id, req.user.id);
        return { record: result.rows[0], animal };
    });
}
// Get unassigned animals
router.get("/unassigned", authMiddleware, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT ${animalResponseColumns} FROM animals WHERE herd_id IS NULL AND user_id=$1`,
            [req.user.id]
        );

        res.json(result.rows);
    } catch (err) {
        console.error(err);
        sendRouteError(res, err, "Failed to get animals that are unassigned");
    }
});

router.get("/dashboard/bootstrap", authMiddleware, async (req, res) => {
    const careWindowDays = normalizeCareWindowDays(req.query.careWindowDays);

    try {
        const [herdsResult, unassignedCountResult] = await Promise.all([
            pool.query("SELECT * FROM herds WHERE user_id = $1 ORDER BY name ASC", [req.user.id]),
            pool.query("SELECT COUNT(*)::int AS count FROM animals WHERE herd_id IS NULL AND user_id = $1", [req.user.id]),
        ]);
        const herds = herdsResult.rows;
        const hasUnassignedAnimals = Number(unassignedCountResult.rows[0]?.count) > 0;
        const unassigned = { id: "unassigned", name: "Unassigned" };
        const defaultHerd = herds[0] || (hasUnassignedAnimals ? unassigned : null);
        const selectedHerd = req.query.herd === "unassigned" ? unassigned
            : herds.find(herd => String(herd.id) === req.query.herd) || defaultHerd;

        if (!selectedHerd) {
            return res.json({
                herds,
                hasUnassignedAnimals,
                selectedHerd: null,
                animals: [],
                careSummary: {
                    vaccinationsDue: 0,
                    vaccinationsDueSoon: 0,
                    upcomingVetVisits: 0,
                    animalUrgencies: {},
                    animalCare: {},
                    careEvents: [],
                },
            });
        }

        const animalsResult = selectedHerd.id === "unassigned"
            ? await pool.query(`SELECT ${animalResponseColumns} FROM animals WHERE herd_id IS NULL AND user_id = $1 ORDER BY name ASC`, [req.user.id])
            : await pool.query(`SELECT ${animalResponseColumns} FROM animals WHERE herd_id = $1 AND user_id = $2 ORDER BY name ASC`, [selectedHerd.id, req.user.id]);
        const careSummary = await getHerdCareSummaryData(req.user.id, selectedHerd.id, careWindowDays);

        res.json({
            herds,
            hasUnassignedAnimals,
            defaultHerd,
            selectedHerd,
            animals: animalsResult.rows,
            careSummary,
        });
    } catch (err) {
        console.error(err);
        sendRouteError(res, err, "Failed to load dashboard data");
    }
});

// Get animals by herd
router.get("/herd/:herdId", authMiddleware, async (req, res) => {
    const { herdId } = req.params;

    try {
        let result;
        if (herdId === "unassigned") {
            result = await pool.query(
                `SELECT ${animalResponseColumns} FROM animals WHERE herd_id IS NULL AND user_id=$1 ORDER BY name ASC`,
                [req.user.id]
            );
        } else {
            result = await pool.query(
                `SELECT ${animalResponseColumns} FROM animals WHERE herd_id=$1 AND user_id=$2 ORDER BY name ASC`,
                [herdId, req.user.id]
            );
        }

        res.json(result.rows);
    } catch (err) {
        console.error(err);
        sendRouteError(res, err, "Failed to get animals for herd");
    }
});

router.get("/herd/:herdId/care-summary", authMiddleware, async (req, res) => {
    const { herdId } = req.params;
    const careWindowDays = normalizeCareWindowDays(req.query.careWindowDays);

    try {
        res.json(await getHerdCareSummaryData(req.user.id, herdId, careWindowDays));
    } catch (err) {
        console.error(err);
        sendRouteError(res, err, "Failed to get herd care summary");
    }
});

router.get("/:id/weight-records", authMiddleware, async (req, res) => {
    try {
        const animal = await ensureAnimalOwner(req.params.id, req.user.id);
        if (!animal) return res.status(404).json({ error: "Animal not found" });

        const result = await pool.query(
            `SELECT *
             FROM weight_records
             WHERE animal_id = $1 AND user_id = $2
             ORDER BY recorded_date ASC, created_at ASC, id ASC`,
            [req.params.id, req.user.id]
        );

        res.json(result.rows);
    } catch (err) {
        console.error(err);
        sendRouteError(res, err, "Failed to fetch weight records");
    }
});

router.post("/:id/weight-records", authMiddleware, async (req, res) => {
    const weight = normalizeWeightValue(req.body.weight);
    const unit = normalizeWeightUnit(req.body.unit);
    const recordedDate = normalizeDateOnly(
        req.body.recorded_date || new Date().toISOString().slice(0, 10),
        { label: "Recorded date", required: true }
    );
    const notes = req.body.notes || "";

    if (!weight) return res.status(400).json({ error: "A positive weight is required" });
    if (recordedDate.error) return res.status(400).json({ error: recordedDate.error });

    try {
        const saved = await changeWeightRecord(req, client => client.query(
            `INSERT INTO weight_records (user_id, animal_id, recorded_date, weight, unit, notes)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
            [req.user.id, req.params.id, recordedDate.value, weight, unit, notes]
        ));
        res.status(201).json(saved);
    } catch (err) {
        if (!err.status) console.error(err);
        sendRouteError(res, err, "Failed to create weight record");
    }
});

router.put("/:id/weight-records/:recordId", authMiddleware, async (req, res) => {
    const weight = normalizeWeightValue(req.body.weight);
    const unit = normalizeWeightUnit(req.body.unit);
    const recordedDate = normalizeDateOnly(
        req.body.recorded_date || new Date().toISOString().slice(0, 10),
        { label: "Recorded date", required: true }
    );
    const notes = req.body.notes || "";

    if (!weight) return res.status(400).json({ error: "A positive weight is required" });
    if (recordedDate.error) return res.status(400).json({ error: recordedDate.error });

    try {
        const saved = await changeWeightRecord(req, client => client.query(
            `UPDATE weight_records
             SET recorded_date=$1, weight=$2, unit=$3, notes=$4,
                 updated_at=CURRENT_TIMESTAMP, record_version=record_version+1
             WHERE id=$5 AND animal_id=$6 AND user_id=$7 RETURNING *`,
            [recordedDate.value, weight, unit, notes, req.params.recordId, req.params.id, req.user.id]
        ));
        res.json(saved);
    } catch (err) {
        if (!err.status) console.error(err);
        sendRouteError(res, err, "Failed to update weight record");
    }
});

router.delete("/:id/weight-records/:recordId", authMiddleware, async (req, res) => {
    try {
        const { animal } = await changeWeightRecord(req, client => client.query(
            "DELETE FROM weight_records WHERE id=$1 AND animal_id=$2 AND user_id=$3",
            [req.params.recordId, req.params.id, req.user.id]
        ));
        res.json({ message: "Weight record deleted", animal });
    } catch (err) {
        if (!err.status) console.error(err);
        sendRouteError(res, err, "Failed to delete weight record");
    }
});

// Get all animals for logged in user
router.get("/", authMiddleware, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT ${animalResponseColumns} FROM animals WHERE user_id = $1 ORDER BY id ASC`,
            [req.user.id]
        );
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        sendRouteError(res, err, "Failed to fetch animals");
    }
});

// Multer storage configuration - store in memory as buffer
const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
  fileFilter: function (req, file, cb) {
    if (supportedImageTypes.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Unsupported image type"), false);
    }
  }
});

// Upload an image to R2. Database storage remains as a temporary fallback
// for installations that have not configured R2 yet.
router.post(
  "/:id/upload",
  authMiddleware,
  upload.single("image"),
  async (req, res) => {
    try {
      const animalId = req.params.id;
      if (!req.file) {
        return res.status(400).json({ error: "No image uploaded" });
      }

      const imageMimeType = detectImageMimeType(req.file.buffer);
      if (!imageMimeType || !supportedImageTypes.has(imageMimeType)) {
        return res.status(400).json({
          error: "Unsupported image format. Please use JPG, PNG, GIF, WebP, or AVIF.",
        });
      }

      // Check if animal exists
      const animalCheck = await pool.query(
        "SELECT id, image_key FROM animals WHERE id = $1 AND user_id = $2",
        [animalId, req.user.id]
      );

      if (animalCheck.rows.length === 0) {
        return res.status(404).json({ error: "Animal not found" });
      }

      if (isR2Configured()) {
        const oldImageKey = animalCheck.rows[0].image_key;
        const imageKey = createAnimalImageKey(req.user.id, animalId, imageMimeType);

        await uploadObject({
          key: imageKey,
          body: req.file.buffer,
          contentType: imageMimeType,
        });

        try {
          await pool.query(
            `UPDATE animals
             SET image_key = $1,
                 image_mime_type = $2,
                 image_data = NULL
             WHERE id = $3 AND user_id = $4`,
            [imageKey, imageMimeType, animalId, req.user.id]
          );
        } catch (err) {
          await deleteObject(imageKey).catch(() => {});
          throw err;
        }

        if (oldImageKey && oldImageKey !== imageKey) {
          await deleteObject(oldImageKey).catch((err) => {
            console.error("Failed to delete replaced R2 image:", err);
          });
        }
      } else {
        await pool.query(
          `UPDATE animals
           SET image_data = $1,
               image_mime_type = $2,
               image_key = NULL
           WHERE id = $3 AND user_id = $4`,
          [req.file.buffer, imageMimeType, animalId, req.user.id]
        );
      }

      res.json({ message: "Image uploaded successfully", animal_id: animalId });

    } catch (err) {
      console.error(err);
      sendRouteError(res, err, "Upload failed");
    }
  }
);

router.get("/:id/image-url", authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT image_key FROM animals WHERE id = $1 AND user_id = $2",
      [req.params.id, req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: "Animal not found" });
    }

    const imageKey = result.rows[0].image_key;
    if (!imageKey) {
      return res.status(404).json({ error: "No R2 image found for this animal" });
    }
    if (!isR2Configured()) {
      return res.status(503).json({ error: "R2 is not configured" });
    }

    res.set("Cache-Control", "private, no-store");
    res.json({
      url: await getSignedDownloadUrl(imageKey),
      expiresIn: require("../config/env").r2.signedUrlTtlSeconds,
    });
  } catch (err) {
    console.error(err);
    sendRouteError(res, err, "Failed to create image URL");
  }
});

// Get image from database
router.get(
  "/:id/image",
  authMiddleware,
  async (req, res) => {
    try {
      const animalId = req.params.id;

      const result = await pool.query(
        "SELECT image_data, image_mime_type, image_key FROM animals WHERE id = $1 AND user_id = $2",
        [animalId, req.user.id]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: "Animal not found" });
      }

      if (result.rows[0].image_key && isR2Configured()) {
        return res.redirect(302, await getSignedDownloadUrl(result.rows[0].image_key));
      }

      const imageData = result.rows[0].image_data;
      if (!imageData) {
        return res.status(404).json({ error: "No image found for this animal" });
      }

      const imageMimeType =
        result.rows[0].image_mime_type || detectImageMimeType(imageData);

      if (!imageMimeType) {
        return res.status(415).json({ error: "Unsupported stored image format" });
      }

      res.set({
        "Content-Type": imageMimeType,
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
      });
      res.send(imageData);

    } catch (err) {
      console.error(err);
      sendRouteError(res, err, "Failed to retrieve image");
    }
  }
);

// Delete image
router.delete(
  "/:id/upload",
  authMiddleware,
  async (req, res) => {
    try {
      const animalId = req.params.id;

      const animalResult = await pool.query(
        "SELECT id, image_key FROM animals WHERE id = $1 AND user_id = $2",
        [animalId, req.user.id]
      );

      if (animalResult.rows.length === 0) {
        return res.status(404).json({ error: "Animal not found" });
      }

      const imageKey = animalResult.rows[0].image_key;
      if (imageKey) {
        await deleteObject(imageKey);
      }

      await pool.query(
        "UPDATE animals SET image_data = NULL, image_mime_type = NULL, image_key = NULL WHERE id = $1 AND user_id = $2",
        [animalId, req.user.id]
      );

      res.json({ message: "Image removed successfully" });
    } catch (err) {
      console.error(err);
      sendRouteError(res, err, "Failed to remove image");
    }
  }
);

// Get a single animal by ID
router.get("/:id", authMiddleware, async (req, res) => {
    const { id } = req.params;
    try {
        const result = await pool.query(
            `SELECT ${animalResponseColumns} FROM animals WHERE id = $1 AND user_id = $2`,
            [id, req.user.id]
        );
        if (result.rows.length === 0) return res.status(404).json({ error: "Animal not found" });
        res.json(result.rows[0]);
    } catch (err) {
        console.error(err);
        sendRouteError(res, err, "Failed to fetch animal");
    }
});

// Create a new animal
router.post("/", authMiddleware, async (req, res) => {
    let {
        herd_id,
        name,
        species,
        sex,
        birthdate,
        age,
        comments,
        weight,
        behavior,
        tag_id,
        image_url,
        status,
        deceased_date,
        deceased_notes,
        dam_id,
        sire_id,
        birth_weight,
        birth_notes,
    } = req.body;

    // Handle "unassigned" herd
    herd_id = herd_id === "unassigned" || herd_id === "" ? null : normalizeNullableId(herd_id);
    name = String(name || "").trim();
    species = String(species || "").trim();
    age = normalizeNullableInteger(age);
    weight = normalizeNullableDecimal(weight);
    birth_weight = normalizeNullableDecimal(birth_weight);
    const normalizedBirthdate = normalizeDateOnly(birthdate, { label: "Birthdate" });
    const normalizedDeceasedDate = normalizeDateOnly(deceased_date, { label: "Deceased date" });
    if (normalizedBirthdate.error) return res.status(400).json({ error: normalizedBirthdate.error });
    if (normalizedDeceasedDate.error) return res.status(400).json({ error: normalizedDeceasedDate.error });
    birthdate = normalizedBirthdate.value;
    deceased_date = normalizedDeceasedDate.value;
    dam_id = normalizeNullableId(dam_id);
    sire_id = normalizeNullableId(sire_id);
    status = normalizeAnimalStatus(status);
    if (status !== "deceased") {
        deceased_date = null;
        deceased_notes = null;
    }

    try {
        if (!species) {
            return res.status(400).json({ error: "Species is required." });
        }
        if (name.length > 160) {
            return res.status(400).json({ error: "Name is too long." });
        }
        if (species.length > 120) {
            return res.status(400).json({ error: "Species is too long." });
        }
        if ((age !== null && age < 0) || (weight !== null && weight <= 0) || (birth_weight !== null && birth_weight <= 0)) {
            return res.status(400).json({ error: "Age cannot be negative and weights must be greater than zero." });
        }
        const relationshipError = await validateAnimalRelationships(req.user.id, {
            herdId: herd_id,
            damId: dam_id,
            sireId: sire_id,
        });
        if (relationshipError) return res.status(400).json({ error: relationshipError });

        const result = await pool.query(
            `INSERT INTO animals
            (user_id, herd_id, name, species, sex, birthdate, age, comments, weight, behavior, tag_id, image_url, birth_weight, birth_notes, status, deceased_date, deceased_notes, dam_id, sire_id)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) 
            RETURNING ${animalResponseColumns}`,
            [req.user.id, herd_id, name, species, sex, birthdate, age, comments, weight, behavior, tag_id, image_url, birth_weight, birth_notes || null, status, deceased_date || null, deceased_notes || null, dam_id, sire_id]
        );
        res.status(201).json(result.rows[0]);
    } catch (err) {
        console.error(err);
        sendRouteError(res, err, "Failed to create animal");
    }
});

// Update an existing animal
router.put("/:id", authMiddleware, async (req, res) => {
    const { id } = req.params;
    let {
        herd_id,
        name,
        species,
        sex,
        birthdate,
        age,
        comments,
        weight,
        behavior,
        tag_id,
        image_url,
        status,
        deceased_date,
        deceased_notes,
        dam_id,
        sire_id,
    } = req.body;

    // Handle "unassigned" herd
    herd_id = herd_id === "unassigned" || herd_id === "" ? null : normalizeNullableId(herd_id);
    name = String(name || "").trim();
    species = String(species || "").trim();
    age = normalizeNullableInteger(age);
    weight = normalizeNullableDecimal(weight);
    const normalizedBirthdate = normalizeDateOnly(birthdate, { label: "Birthdate" });
    const normalizedDeceasedDate = normalizeDateOnly(deceased_date, { label: "Deceased date" });
    if (normalizedBirthdate.error) return res.status(400).json({ error: normalizedBirthdate.error });
    if (normalizedDeceasedDate.error) return res.status(400).json({ error: normalizedDeceasedDate.error });
    birthdate = normalizedBirthdate.value;
    deceased_date = normalizedDeceasedDate.value;
    dam_id = normalizeNullableId(dam_id);
    sire_id = normalizeNullableId(sire_id);
    status = normalizeAnimalStatus(status);
    if (status !== "deceased") {
        deceased_date = null;
        deceased_notes = null;
    }

    try {
        if (!species) {
            return res.status(400).json({ error: "Species is required." });
        }
        if (name.length > 160) {
            return res.status(400).json({ error: "Name is too long." });
        }
        if (species.length > 120) {
            return res.status(400).json({ error: "Species is too long." });
        }
        if ((age !== null && age < 0) || (weight !== null && weight <= 0)) {
            return res.status(400).json({ error: "Age cannot be negative and weight must be greater than zero." });
        }
        const relationshipError = await validateAnimalRelationships(req.user.id, {
            herdId: herd_id,
            damId: dam_id,
            sireId: sire_id,
            currentAnimalId: id,
        });
        if (relationshipError) return res.status(400).json({ error: relationshipError });

        const historyDate = normalizeDateOnly(req.body.weight_record_date, { label: "Recorded date" });
        if (historyDate.error) return res.status(400).json({ error: historyDate.error });

        const saved = await withTransaction(async client => {
            const current = await lockAnimal(client, req, req.body.record_version);
            // The General form doesn't edit parent links or the image URL.
            if (!Object.hasOwn(req.body, "dam_id")) dam_id = current.dam_id;
            if (!Object.hasOwn(req.body, "sire_id")) sire_id = current.sire_id;
            if (!Object.hasOwn(req.body, "image_url")) image_url = current.image_url;
            const result = await client.query(
                `UPDATE animals SET herd_id=$1, name=$2, species=$3, sex=$4, birthdate=$5, age=$6,
                     comments=$7, weight=$8, behavior=$9, tag_id=$10, image_url=$13, status=$14,
                     deceased_date=$15, deceased_notes=$16, dam_id=$17, sire_id=$18,
                     record_version=record_version+1
                 WHERE id=$11 AND user_id=$12 RETURNING ${animalResponseColumns}`,
                [herd_id, name, species, sex, birthdate, age, comments, weight, behavior, tag_id,
                 id, req.user.id, image_url, status, deceased_date || null, deceased_notes || null, dam_id, sire_id]
            );
            if (historyDate.value && weight && Number(current.weight) !== weight) {
                await client.query(
                    `INSERT INTO weight_records (user_id, animal_id, recorded_date, weight, unit, notes)
                     VALUES ($1, $2, $3, $4, 'lb', 'Logged from General weight field')`,
                    [req.user.id, id, historyDate.value, weight]
                );
                return syncAnimalCurrentWeight(client, id, req.user.id);
            }
            return result.rows[0];
        });
        res.json(saved);
    } catch (err) {
        if (!err.status) console.error(err);
        sendRouteError(res, err, "Failed to update animal");
    }
});
// Update birth data for an animal (separate endpoint)
router.put("/:id/birth-data", authMiddleware, async (req, res) => {
    const { id } = req.params;
    const { birth_notes } = req.body;
    const birth_weight = normalizeNullableDecimal(req.body.birth_weight);

    try {
        if (birth_weight !== null && birth_weight <= 0) {
            return res.status(400).json({ error: "Birth weight must be greater than zero." });
        }
        const result = await pool.query(
            `UPDATE animals SET birth_weight=$1, birth_notes=$2
             WHERE id=$3 AND user_id=$4
             RETURNING ${animalResponseColumns}`,
            [birth_weight, birth_notes, id, req.user.id]
        );

        if (result.rows.length === 0) return res.status(404).json({ error: "Animal not found" });
        res.json(result.rows[0]);
    } catch (err) {
        console.error(err);
        sendRouteError(res, err, "Failed to update birth data");
    }
});

// Delete animal
router.delete("/:id", authMiddleware, async (req, res) => {
    const params = [req.params.id, req.user.id];
    try {
        const imageKey = await withTransaction(async client => {
            const animal = await lockAnimal(client, req, req.body?.record_version);
            await client.query(
                `WITH removed AS (
                     DELETE FROM births WHERE offspring_id=$1 AND user_id=$2 RETURNING reproduction_id
                 ), counts AS (
                     SELECT reproduction_id, COUNT(*)::int AS total FROM removed GROUP BY reproduction_id
                 )
                 UPDATE reproductions r
                 SET offspring_count=GREATEST(COALESCE(r.offspring_count, 0) - counts.total, 0),
                     updated_at=CURRENT_TIMESTAMP
                 FROM counts WHERE r.id=counts.reproduction_id AND r.user_id=$2`, params
            );
            await client.query("DELETE FROM animals WHERE id=$1 AND user_id=$2", params);
            return animal.image_key;
        });
        if (imageKey) {
            await deleteObject(imageKey).catch((err) => {
                console.error("Failed to delete animal image from R2:", err);
            });
        }
        res.json({ message: "Animal deleted successfully" });
    } catch (err) {
        if (!err.status) console.error(err);
        sendRouteError(res, err, "Failed to delete animal");
    }
});
module.exports = router;
