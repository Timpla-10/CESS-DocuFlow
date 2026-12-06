const express = require('express');
const router = express.Router();
const ServiceFeedbackController = require('../controllers/serviceFeedbackController');
const { verifyUser } = require('../middleware/authMiddleware');

// All service feedback routes require an authenticated active user
router.use(verifyUser);

router.get('/', ServiceFeedbackController.listFeedback);
router.get('/summary', ServiceFeedbackController.getSummary);
router.get('/mine', ServiceFeedbackController.listMyFeedback);
router.post('/', ServiceFeedbackController.submitFeedback);

module.exports = router;
