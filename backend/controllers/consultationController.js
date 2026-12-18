const ConsultationService = require('../services/consultationService');

const ConsultationController = {
  /** GET /api/consultations/recipients */
  async listRecipients(req, res, next) {
    try {
      const recipients = await ConsultationService.listRecipients(req.user);
      res.json({ count: recipients.length, recipients });
    } catch (err) {
      next(err);
    }
  },

  /** GET /api/consultations */
  async listConsultations(req, res, next) {
    try {
      const result = await ConsultationService.listConsultations(req.user, {
        status: req.query.status,
        scope: req.query.scope,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /** GET /api/consultations/:id */
  async getConsultation(req, res, next) {
    try {
      const consultation = await ConsultationService.getConsultationById(req.user, req.params.id);
      res.json({ consultation });
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/consultations */
  async submitConsultation(req, res, next) {
    try {
      const { assigneeId, recipientId, purpose } = req.body || {};
      const consultation = await ConsultationService.submitConsultation(req.user, {
        assigneeId: assigneeId || recipientId,
        purpose,
      });
      res.status(201).json({
        message: 'Consultation request submitted successfully.',
        consultation,
      });
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/consultations/:id/respond (alias PATCH /api/consultations/:id) */
  async respondToConsultation(req, res, next) {
    try {
      const { message, status } = req.body || {};
      const consultation = await ConsultationService.respondToConsultation(req.user, req.params.id, {
        message,
        status,
      });
      res.json({
        message: 'Consultation updated successfully.',
        consultation,
      });
    } catch (err) {
      next(err);
    }
  },
};

module.exports = ConsultationController;
