const express = require('express');
const router = express.Router();
const FacultyProfileController = require('../controllers/facultyProfileController');
const { verifyUser } = require('../middleware/authMiddleware');

router.use(verifyUser);

router.get('/', FacultyProfileController.listProfiles);
router.get('/:ownerId', FacultyProfileController.getProfile);
router.put('/:ownerId', FacultyProfileController.saveProfile);

module.exports = router;
