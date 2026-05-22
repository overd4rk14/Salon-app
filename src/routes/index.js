'use strict';

const express = require('express');
const router = express.Router();

const homeController = require('../controllers/homeController');
const serviceController = require('../controllers/serviceController');
const masterController = require('../controllers/masterController');
const appointmentController = require('../controllers/appointmentController');
const accountController = require('../controllers/accountController');
const adminController = require('../controllers/adminController');
const authController = require('../controllers/authController');
const { requireAuth, requireRole } = require('../middleware/auth');

router.get('/', homeController.index);

router.get('/auth/login', authController.showLogin);
router.post('/auth/login', authController.login);
router.get('/auth/register', authController.showRegister);
router.post('/auth/register', authController.register);
router.post('/auth/logout', authController.logout);
router.get('/auth/logout', authController.logout);

router.get('/services', serviceController.listPage);
router.get('/services/:id', serviceController.detailPage);

router.get('/masters', masterController.listPage);
router.get('/masters/:id', masterController.detailPage);

router.get('/appointments/new', requireRole('client'), appointmentController.bookingPage);

router.get('/account', requireRole('client'), accountController.clientDashboard);
router.get('/account/master', requireRole('master'), accountController.masterDashboard);

router.get('/admin', requireRole('admin'), adminController.dashboard);
router.get('/admin/services', requireRole('admin'), adminController.servicesPage);
router.get('/admin/users', requireRole('admin'), adminController.usersPage);
router.get('/admin/clients', requireRole('admin'), adminController.clientsPage);
router.get('/admin/masters', requireRole('admin'), adminController.mastersPage);
router.get('/admin/categories', requireRole('admin'), adminController.categoriesPage);
router.get('/admin/schedules', requireRole('admin'), adminController.schedulesPage);
router.get('/admin/appointments', requireRole('admin'), adminController.appointmentsPage);
router.get('/admin/reports', requireRole('admin'), adminController.reportsPage);

module.exports = router;
