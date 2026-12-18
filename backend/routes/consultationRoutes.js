const express = require('express');
const router = express.Router();
const ConsultationController = require('../controllers/consultationController');
const { verifyUser } = require('../middleware/authMiddleware');

router.use(verifyUser);

// Static routes mounted ABOVE /:id
router.get('/recipients', ConsultationController.listRecipients);
router.get('/', ConsultationController.listConsultations);
router.post('/', ConsultationController.submitConsultation);
router.get('/:id', ConsultationController.getConsultation);
router.post('/:id/respond', ConsultationController.respondToConsultation);
router.patch('/:id', ConsultationController.respondToConsultation);

module.exports = router;
