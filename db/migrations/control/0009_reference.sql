-- Launch gates (§1.3, §21.5): G01-G11 (organizational / hybrid / technical) and NN01-NN12 (the 12 non-negotiables).
-- Every gate starts 'open' and blocking; approval is two-person through the console (§15.1). `auto_check` names the
-- GatesService check that fills last_auto_result (stage A4).
INSERT INTO launch_gates (id, title_es, title_en, spec_ref, kind, blocking, status, auto_check) VALUES
  ('G01', 'Carta de no objeción del sandbox de ASFI y visto bueno legal', 'ASFI sandbox no-objection / counsel sign-off', '§1.5', 'organizational', true, 'open', NULL),
  ('G02', 'Pentest independiente, 0 hallazgos críticos o altos abiertos', 'Independent pen test, 0 open critical/high', '§1.5, NN-11', 'hybrid', true, 'open', 'findings_open_critical_high'),
  ('G03', 'Modelo de amenazas y DPIA revisados', 'Threat model + DPIA reviewed', '§1.5', 'organizational', true, 'open', NULL),
  ('G04', 'Comprensión del permiso probada con comerciantes', 'Consent comprehension tested with merchants', '§1.5', 'organizational', true, 'open', NULL),
  ('G05', 'Revisión de seguridad y legal de Banco A, cláusulas de datos', 'Banco A security + legal review, data clauses', '§1.5', 'organizational', true, 'open', NULL),
  ('G06', 'Simulacro de respuesta a incidentes', 'Incident-response tabletop', '§1.5, NN-12', 'hybrid', true, 'open', 'incident_drill_closed'),
  ('G07', 'Restauración de respaldo probada', 'Backup restore tested', '§1.5, §1.4 J', 'technical', true, 'open', 'restore_test_recent'),
  ('G08', '100 % MFA para personal y usuarios de entidades', '100 % MFA staff + lender users', '§1.5, NN-4', 'technical', true, 'open', 'mfa_coverage'),
  ('G09', 'Registros y alertas activos y probados', 'Logging + alerts live and tested', '§1.5', 'hybrid', true, 'open', 'alerts_drill_recent'),
  ('G10', 'Acuerdos de datos (DPA) firmados con los proveedores', 'Vendor DPAs signed', '§1.5, §1.4 O', 'organizational', true, 'open', NULL),
  ('G11', 'Todos los equipos de los oficiales en MDM', 'All officer devices in MDM', '§1.5, §1.4 M', 'organizational', true, 'open', NULL),
  ('NN01', 'Ningún dato sale sin un permiso válido', 'No data leaves without valid consent', 'NN-1', 'technical', true, 'open', 'nonneg_test_evidence'),
  ('NN02', 'Cifrar todo', 'Encrypt everything', 'NN-2', 'technical', true, 'open', 'nonneg_test_evidence'),
  ('NN03', 'Bases de datos y llaves separadas', 'Separate databases and keys', 'NN-3', 'technical', true, 'open', 'nonneg_test_evidence'),
  ('NN04', 'Acceso fuerte para todos', 'Strong login for everyone', 'NN-4', 'technical', true, 'open', 'nonneg_test_evidence'),
  ('NN05', 'Mínimo privilegio, sin acceso permanente', 'Least privilege, no standing access', 'NN-5', 'technical', true, 'open', 'nonneg_test_evidence'),
  ('NN06', 'Registrar cada acceso', 'Log every access', 'NN-6', 'technical', true, 'open', 'nonneg_test_evidence'),
  ('NN07', 'Recolectar lo mínimo', 'Collect the minimum', 'NN-7', 'technical', true, 'open', 'nonneg_test_evidence'),
  ('NN08', 'Solo la persona puede dar permiso', 'Only the borrower can consent', 'NN-8', 'technical', true, 'open', 'nonneg_test_evidence'),
  ('NN09', 'Documentos con hash al subir y guardados sin cambios', 'Documents hashed at upload and stored write-once', 'NN-9', 'technical', true, 'open', 'nonneg_test_evidence'),
  ('NN10', 'Nada sensible por WhatsApp ni SMS', 'No sensitive data over WhatsApp or SMS', 'NN-10', 'technical', true, 'open', 'nonneg_test_evidence'),
  ('NN11', 'Pentest independiente aprobado', 'Independent pen test passed', 'NN-11', 'technical', true, 'open', 'findings_open_critical_high'),
  ('NN12', 'Respuesta a incidentes lista (72 h)', 'Incident response ready (72 h)', 'NN-12', 'technical', true, 'open', 'incident_drill_closed');
