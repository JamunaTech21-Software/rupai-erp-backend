import { Router } from 'express';

import { optionsRouter } from './lib/resource.js';
import { requireAuth } from './middleware/auth.js';
import { budgetDetailsRouter } from './modules/budget/budgetDetails.js';
import { budgetExtrasRouter, budgetsRouter } from './modules/budget/budgets.js';
import { departmentBudgetExtrasRouter, departmentBudgetsRouter } from './modules/budget/departmentBudgets.js';
import { budgetExpenseExtrasRouter, budgetExpensesRouter } from './modules/budget/expenses.js';
import { budgetApprovalsRouter } from './modules/budget/approvals.js';
import { budgetVsActualRouter } from './modules/budget/budgetVsActual.js';
import { budgetUtilizationRouter } from './modules/budget/utilization.js';
import { budgetExpenseForecastRouter } from './modules/budget/expenseForecast.js';
import { budgetDashboardRouter } from './modules/budget/dashboard.js';
import { budgetOverviewRouter } from './modules/budget/overview.js';
import { budgetRevisionExtrasRouter, budgetRevisionsRouter } from './modules/budget/revisions.js';
import { budgetTransferExtrasRouter, budgetTransfersRouter } from './modules/budget/transfers.js';
import {
  budgetAllocationExtrasRouter,
  budgetAllocationViewRouter,
  budgetAllocationsRouter,
} from './modules/budget/allocations.js';
import './modules/budget/heads.js';
import { budgetSettingsRouter } from './modules/budget/settings.js';
import { budgetWorkflowRouter } from './modules/budget/workflow.js';
import { approvalSettingsRouter, approvalsRouter } from './modules/approval/routes.js';
import { authRouter } from './modules/auth/routes.js';
import { divisionsRouter, sectionsRouter } from './modules/estate/divisions.js';
import { estatesRouter } from './modules/estate/estates.js';
import { fieldsRouter } from './modules/estate/fields.js';
import { landDocumentsRouter, landPaymentsRouter, landRecordsRouter } from './modules/estate/land.js';
import { mapRouter } from './modules/estate/map.js';
import { mouzasRouter } from './modules/estate/mouzas.js';
import { contractorExtrasRouter, contractorsRouter } from './modules/hr/contractors.js';
import { employeeExtrasRouter, employeesRouter } from './modules/hr/employees.js';
import { workerImportRouter } from './modules/hr/workerImport.js';
import { workerExtrasRouter, workersRouter } from './modules/hr/workers.js';
import { associationExtrasRouter, associationsRouter } from './modules/master/associations.js';
import { auctionCenterExtrasRouter, auctionCentersRouter } from './modules/master/auctionCenters.js';
import { auctionScheduleExtrasRouter, auctionSchedulesRouter } from './modules/master/auctionSchedules.js';
import {
  brokerSalePositionExtrasRouter,
  brokerSalePositionsRouter,
} from './modules/master/brokerSalePositions.js';
import { brokerExtrasRouter, brokersRouter } from './modules/master/brokers.js';
import { buyerExtrasRouter, buyersRouter } from './modules/master/buyers.js';
import { masterDataRouter } from './modules/master/dashboard.js';
import {
  regulatoryAuthoritiesRouter,
  regulatoryAuthorityExtrasRouter,
} from './modules/master/regulatoryAuthorities.js';
import { loginHistoryRouter } from './modules/auth/loginHistory.js';
import { reloadDepartments } from './modules/budget/departments.js';
import { budgetDepartmentExtrasRouter, budgetDepartmentsRouter } from './modules/master/budgetDepartments.js';
import { budgetHeadExtrasRouter, budgetHeadsRouter } from './modules/master/budgetHeads.js';
import { financialYearExtrasRouter, financialYearsRouter } from './modules/master/financialYears.js';
import { seasonExtrasRouter, seasonsRouter } from './modules/master/seasons.js';
import { teaGradeExtrasRouter, teaGradesRouter } from './modules/master/teaGrades.js';
import { teaWarehouseExtrasRouter, teaWarehousesRouter } from './modules/master/teaWarehouses.js';
import { bushRegisterRouter, bushRowsRouter } from './modules/plantation/bushRegister.js';
import { censusesRouter, censusReportRouter } from './modules/plantation/censuses.js';
import { nurseriesRouter, nurseryPanelsRouter } from './modules/plantation/nurseries.js';
import { plantingsRouter } from './modules/plantation/plantings.js';
import { replantingRouter, replantingStepsRouter } from './modules/plantation/replanting.js';
import { documentCategoriesRouter, documentCategoryExtrasRouter } from './modules/documents/categories.js';
import { documentDashboardRouter } from './modules/documents/dashboard.js';
import { documentExtrasRouter, documentsRouter } from './modules/documents/documents.js';
import { documentRenewalRouter } from './modules/documents/renewals.js';
import { notificationsRouter } from './modules/notifications/routes.js';
import { documentSettingsRouter, documentTypeExpiryRouter } from './modules/documents/settings.js';
import { documentTypeExtrasRouter, documentTypesRouter } from './modules/documents/types.js';
import { filesRouter, sendFileContent } from './modules/files/routes.js';
import { weatherAverageRainfallRouter } from './modules/weather/averageRainfall.js';
import { weatherDashboardRouter } from './modules/weather/dashboard.js';
import { weatherForecastRouter } from './modules/weather/forecast.js';
import { weatherEntriesRouter, weatherEntryExtrasRouter } from './modules/weather/entries.js';
import { weatherRainfallSummaryRouter } from './modules/weather/rainfallSummary.js';
import { weatherReportsRouter } from './modules/weather/reports.js';
import { weatherStationExtrasRouter, weatherStationsRouter } from './modules/weather/stations.js';

/** Everything under /api/v1. Each RP1 story mounts its router here. */
export const api = Router();

// Public: sign in and renew the token.
api.use('/auth', authRouter);

// A file's content, for <img src>: needs the signed link from the upload answer, not a token (RP1-10).
api.get('/files/:id/content', sendFileContent);

// Everything below needs a signed-in user (RP1-8).
api.use(requireAuth);

api.use('/files', filesRouter);

// RP1-A Estate Management
api.use('/estates', estatesRouter);
api.use('/divisions', divisionsRouter);
api.use('/sections', sectionsRouter);
api.use('/fields', fieldsRouter);
api.use('/map', mapRouter);
api.use('/mouzas', mouzasRouter);
api.use('/land-records', landRecordsRouter);
api.use('/land-payments', landPaymentsRouter);
api.use('/land-documents', landDocumentsRouter);

// RP1-B Plantation Management
api.use('/nurseries', nurseryPanelsRouter, nurseriesRouter);
api.use('/field-plantings', plantingsRouter);
api.use('/replanting-projects', replantingStepsRouter, replantingRouter);
api.use('/plant-censuses', censusReportRouter, censusesRouter);
api.use('/bush-registers', bushRowsRouter, bushRegisterRouter);
api.use('/employees', employeeExtrasRouter, employeesRouter);
api.use('/workers', workerImportRouter, workerExtrasRouter, workersRouter);
api.use('/contractors', contractorExtrasRouter, contractorsRouter);

// RP1-305 budget departments from Master Data → Department, fresh for every budget request.
api.use(reloadDepartments);

// RP1-K Master Data
api.use('/seasons', seasonExtrasRouter, seasonsRouter);
api.use('/financial-years', financialYearExtrasRouter, financialYearsRouter);
api.use('/budget-heads', budgetHeadExtrasRouter, budgetHeadsRouter);
api.use('/budget-departments', budgetDepartmentExtrasRouter, budgetDepartmentsRouter);
api.use('/tea-grades', teaGradeExtrasRouter, teaGradesRouter);
api.use('/tea-warehouses', teaWarehouseExtrasRouter, teaWarehousesRouter);
api.use('/associations', associationExtrasRouter, associationsRouter);
api.use('/regulatory-authorities', regulatoryAuthorityExtrasRouter, regulatoryAuthoritiesRouter);
api.use('/auction-centers', auctionCenterExtrasRouter, auctionCentersRouter);
api.use('/auction-schedules', auctionScheduleExtrasRouter, auctionSchedulesRouter);
api.use('/brokers', brokerExtrasRouter, brokersRouter);
api.use('/broker-sale-positions', brokerSalePositionExtrasRouter, brokerSalePositionsRouter);
api.use('/buyers', buyerExtrasRouter, buyersRouter);
api.use('/master-data', masterDataRouter);
api.use('/document-categories', documentCategoryExtrasRouter, documentCategoriesRouter);
api.use('/document-types', documentTypeExpiryRouter, documentTypeExtrasRouter, documentTypesRouter);
api.use('/document-settings', documentSettingsRouter);
api.use('/budget-settings', budgetSettingsRouter);
api.use('/budgets', budgetAllocationViewRouter, budgetDetailsRouter, budgetExtrasRouter, budgetsRouter);
api.use('/budget-allocations', budgetAllocationExtrasRouter, budgetAllocationsRouter);
api.use('/department-budgets', departmentBudgetExtrasRouter, departmentBudgetsRouter);
api.use('/budget-workflow', budgetWorkflowRouter);
api.use('/budget-expenses', budgetExpenseExtrasRouter, budgetExpensesRouter);
api.use('/budget-revisions', budgetRevisionExtrasRouter, budgetRevisionsRouter);
api.use('/budget-transfers', budgetTransferExtrasRouter, budgetTransfersRouter);
api.use('/budget-approvals', budgetApprovalsRouter);
api.use(
  '/budget',
  budgetOverviewRouter,
  budgetDashboardRouter,
  budgetVsActualRouter,
  budgetUtilizationRouter,
  budgetExpenseForecastRouter,
);
api.use('/documents', documentDashboardRouter, documentExtrasRouter, documentRenewalRouter, documentsRouter);

// RP1-W Weather Management
api.use('/weather-stations', weatherStationExtrasRouter, weatherStationsRouter);
api.use('/weather-entries', weatherEntryExtrasRouter, weatherEntriesRouter);
api.use(
  '/weather',
  weatherDashboardRouter,
  weatherRainfallSummaryRouter,
  weatherAverageRainfallRouter,
  weatherReportsRouter,
  weatherForecastRouter,
);

// RP1-201 N.9 The header bell: document expiry reminders.
api.use('/notifications', notificationsRouter);

// RP1-308 Login History
api.use('/login-history', loginHistoryRouter);

// RP1-I Approval
api.use('/approvals', approvalsRouter);
api.use('/approval-settings', approvalSettingsRouter);

// Dropdowns that pick another record (plan.md §3): /options/estates, /options/divisions?estate=, …
api.use('/options', optionsRouter);
