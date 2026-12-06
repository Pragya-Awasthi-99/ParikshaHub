import { Navigate, Route, Routes } from 'react-router-dom';
import { CandidatePortalPage } from './pages/CandidatePortalPage';
import { ControllerDashboardPage } from './pages/ControllerDashboardPage';
import { EvaluationDashboardPage } from './pages/EvaluationDashboardPage';
import { LandingPage } from './pages/LandingPage';
import { LoginPage } from './pages/LoginPage';
import { OperationsConsolePage } from './pages/OperationsConsolePage';
import { PublicQrVerifyPage } from './pages/PublicQrVerifyPage';
import { ScanningHubDashboardPage } from './pages/ScanningHubDashboardPage';

export function App() {
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/candidate" element={<CandidatePortalPage />} />
      <Route path="/verify" element={<PublicQrVerifyPage />} />
      <Route path="/verify/:qrToken" element={<PublicQrVerifyPage />} />
      <Route path="/controller" element={<ControllerDashboardPage />} />
      <Route path="/scanning-hub" element={<ScanningHubDashboardPage />} />
      <Route path="/evaluation" element={<EvaluationDashboardPage />} />
      <Route path="/ops" element={<OperationsConsolePage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
