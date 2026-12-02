import React, { lazy, Suspense } from 'react';
import { HashRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { ConfigProvider } from './context/ConfigContext';
import { PrivateRoute, AdminRoute } from './components/PrivateRoute';

// Pages (lazy loaded for code splitting)
const Login = lazy(() => import('./pages/Login'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const AdminPanel = lazy(() => import('./pages/AdminPanel'));
const TemplateManager = lazy(() => import('./pages/TemplateManager'));
const GenerateReport = lazy(() => import('./pages/GenerateReport'));
const MultiMasterReport = lazy(() => import('./pages/MultiMasterReport'));
const CustomReport = lazy(() => import('./pages/CustomReport'));
const VisualExcelMapping = lazy(() => import('./pages/VisualExcelMapping'));
const PivotTemplateManager = lazy(() => import('./pages/PivotTemplateManager'));
const ScoreboardDesigner = lazy(() => import('./pages/ScoreboardDesigner'));
const MultiTableDesigner = lazy(() => import('./pages/MultiTableDesigner'));
const FitnessScoreboardDesigner = lazy(() => import('./pages/FitnessScoreboardDesigner'));
const ConsultationScheduleDesigner = lazy(() => import('./pages/ConsultationScheduleDesigner'));
const DoctorEngagementDesigner = lazy(() => import('./pages/DoctorEngagementDesigner'));
const DailyPatientMasterDesigner = lazy(() => import('./pages/DailyPatientMasterDesigner'));
const DoctorDailyEngagementDesigner = lazy(() => import('./pages/DoctorDailyEngagementDesigner'));
const ViewReport = lazy(() => import('./pages/ViewReport'));
const MasterData = lazy(() => import('./pages/MasterData'));
const Automation = lazy(() => import('./pages/Automation'));

// Components
import Layout from './components/Layout';

function App() {
  return (
    <Router>
      <ConfigProvider>
      <ThemeProvider>
      <AuthProvider>
        <Suspense fallback={null}>
        <Routes>
          <Route path="/login" element={<Login />} />

          <Route path="/" element={
            <PrivateRoute>
              <Layout />
            </PrivateRoute>
          }>
            <Route index element={<Dashboard />} />
            <Route path="generate" element={<GenerateReport />} />
            <Route path="multi-master-report" element={<MultiMasterReport />} />
            <Route path="custom-report" element={<CustomReport />} />
            <Route path="view-report" element={<ViewReport />} />
            <Route path="master-data" element={<MasterData />} />
            <Route path="templates" element={<AdminRoute><TemplateManager /></AdminRoute>} />
            <Route path="admin" element={
              <AdminRoute>
                <AdminPanel />
              </AdminRoute>
            } />
            <Route path="automation" element={<AdminRoute><Automation /></AdminRoute>} />
            <Route path="visual-mapper" element={
              <AdminRoute>
                <VisualExcelMapping />
              </AdminRoute>
            } />
            <Route path="pivot-designer" element={
              <AdminRoute>
                <PivotTemplateManager />
              </AdminRoute>
            } />
            <Route path="scoreboard-designer" element={
              <AdminRoute>
                <ScoreboardDesigner />
              </AdminRoute>
            } />
            <Route path="multi-table-designer" element={
              <AdminRoute>
                <MultiTableDesigner />
              </AdminRoute>
            } />
            <Route path="fitness-scoreboard-designer" element={
              <AdminRoute>
                <FitnessScoreboardDesigner />
              </AdminRoute>
            } />
            <Route path="consultation-schedule-designer" element={
              <AdminRoute>
                <ConsultationScheduleDesigner />
              </AdminRoute>
            } />
            <Route path="doctor-engagement-designer" element={
              <AdminRoute>
                <DoctorEngagementDesigner />
              </AdminRoute>
            } />
            <Route path="doctor-daily-engagement-designer" element={
              <AdminRoute>
                <DoctorDailyEngagementDesigner />
              </AdminRoute>
            } />
            <Route path="daily-patient-master-designer" element={
              <AdminRoute>
                <DailyPatientMasterDesigner />
              </AdminRoute>
            } />
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>
      </AuthProvider>
      </ThemeProvider>
      </ConfigProvider>
    </Router>
  );
}

export default App;
