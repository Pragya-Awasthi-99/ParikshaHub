import { Navigate, Route, Routes } from 'react-router-dom';
import { LandingPage } from './pages/LandingPage';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { CandidatePortalPage } from './pages/CandidatePortalPage';
import { PublicQrVerifyPage } from './pages/PublicQrVerifyPage';
import { ControllerDashboardPage } from './pages/ControllerDashboardPage';
import { ScanningHubDashboardPage } from './pages/ScanningHubDashboardPage';
import { EvaluationDashboardPage } from './pages/EvaluationDashboardPage';
import { OperationsConsolePage } from './pages/OperationsConsolePage';

export function App() {
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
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
