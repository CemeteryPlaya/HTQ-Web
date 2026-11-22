/** Старые адреса подбора (/hr/vacancies, /hr/applications, /hr/offers) — на
 *  новые вкладки «Рекрутинга»: закладки и ссылки из писем продолжают работать. */
import { Navigate } from 'react-router-dom';

export function VacanciesRedirect() {
  return <Navigate to="/hr/recruitment" replace />;
}

export function CandidatesRedirect() {
  return <Navigate to="/hr/recruitment?tab=candidates" replace />;
}
