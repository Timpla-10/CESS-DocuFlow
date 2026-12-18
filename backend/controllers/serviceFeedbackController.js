const ServiceFeedbackService = require('../services/serviceFeedbackService');

const ServiceFeedbackController = {
  /**
   * GET /api/service-feedback (alias /api/feedback)
   * Unit-scoped feedback analytics & results (requesters see own evaluations only)
   */
  async listFeedback(req, res, next) {
    try {
      const result = await ServiceFeedbackService.listFeedback(req.user, {
        service: req.query.service || null,
        rating: req.query.rating || null,
        unit: req.query.unit || req.query.origin || null,
        mine: req.query.mine === 'true',
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/service-feedback/summary
   * Returns aggregated satisfaction ratings and service breakdowns without duplicating endpoints
   */
  async getSummary(req, res, next) {
    try {
      const result = await ServiceFeedbackService.listFeedback(req.user, {
        service: req.query.service || null,
        rating: req.query.rating || null,
        unit: req.query.unit || req.query.origin || null,
        mine: req.query.mine === 'true',
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/service-feedback/mine
   * Lists the authenticated requester's own submitted evaluations
   */
  async listMyFeedback(req, res, next) {
    try {
      const result = await ServiceFeedbackService.listFeedback(req.user, {
        service: req.query.service || null,
        rating: req.query.rating || null,
        mine: true,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/service-feedback (alias /api/feedback)
   * Active student or faculty submits a service evaluation (requires specification for Other college services)
   */
  async submitFeedback(req, res, next) {
    try {
      const feedback = await ServiceFeedbackService.submitFeedback(req.user, req.body || {});
      res.status(201).json({
        message: 'Thank you. Your service evaluation has been recorded.',
        feedback,
      });
    } catch (err) {
      next(err);
    }
  },
};

module.exports = ServiceFeedbackController;
