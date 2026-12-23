// src/contracts/personas.ts   (synthetic only; the real messaging adapters refuse these numbers, AS3)
export type BorrowerPersonaKey = 'juana' | 'rosa' | 'mario' | 'pedro' | 'luis' | 'carmen' | 'elena' | 'tomas';
export type OrgPersonaKey = 'ana' | 'raul' | 'lucia' | 'marta' | 'revUno' | 'revDos' | 'sofia' | 'ivan' | 'sara' | 'teo' | 'clara' | 'pablo' | 'felix';
export const DEV_PIN = '274915';                                  // dev/test only; pilot refuses seeded data

export const PERSONAS = {
  orgs: {
    platform: { id: '0192e000-0000-7000-8000-000000000001', kind: 'platform', code: 'PERFILALTO', displayName: 'Perfil Alto' },
    bancoa: { id: '0192e001-0000-7000-8000-000000000001', kind: 'lender', code: 'BANCOA', displayName: 'Banco A',
      branches: { '16JUL': { id: '0192e0b1-0000-7000-8000-000000000001', name: 'Agencia 16 de Julio' },
                  CEJA: { id: '0192e0b1-0000-7000-8000-000000000002', name: 'Agencia Ceja' } } },
    gremio: { id: '0192e002-0000-7000-8000-000000000001', kind: 'gremio', code: 'GREMIO-DEMO-16J', displayName: 'Gremio Demo Feria 16 de Julio', market: 'Feria 16 de Julio' },
  },
  borrowers: {
    juana:  { id: '0192f0aa-0000-7000-8000-000000000001', phone: '+59170000001', ci: '9990012', exp: 'LP', fullName: 'Juana Mamani Quispe',
              business: 'comida_preparada', kycScenario: 'pass', state: 'bancoa_client_consent_active',
              applicationRef: 'PA-2026-000123', certificate: 'CRT-7K2M9QXD3F', shareCode: 'K7M2-9QXD' },
    rosa:   { id: '0192f0aa-0000-7000-8000-000000000002', phone: '+59170000002', ci: '9990027', exp: 'LP', fullName: 'Rosa Condori Lima',
              business: 'ropa_textiles', kycScenario: 'pass', state: 'statements_document_attached' },
    mario:  { id: '0192f0aa-0000-7000-8000-000000000003', phone: '+59170000003', ci: '9990035', exp: 'LP', fullName: 'Mario Huanca Apaza',
              business: 'verduras_frutas', kycScenario: 'pass', state: 'rejected_rebuild_plan' },
    pedro:  { id: '0192f0aa-0000-7000-8000-000000000004', phone: '+59170000004', ci: '9990043', exp: 'LP', fullName: 'Pedro Choque Ticona',
              business: 'abarrotes', kycScenario: 'pass', state: 'round_trip_flag_open' },
    luis:   { id: '0192f0aa-0000-7000-8000-000000000005', phone: '+59170000005', ci: '9990051', exp: 'LP', fullName: 'Luis Quispe Mamani',
              business: 'servicios', kycScenario: 'low_confidence', state: 'kyc_review_open' },
    carmen: { id: '0192f0aa-0000-7000-8000-000000000006', phone: '+59170000006', ci: '9990012', exp: 'LP', fullName: 'Carmen Flores Mamani',
              business: 'carne_pollo', kycScenario: 'duplicate_ci', state: 'duplicate_case_open' },   // extracted CI = Juana's
    elena:  { id: '0192f0aa-0000-7000-8000-000000000007', phone: '+59170000019', ci: '9990078', exp: 'LP', fullName: 'Elena Ticona Choque',
              business: 'artesania', kycScenario: 'pass', state: 'signup_sms_only' },               // ends in 9: no WhatsApp
    tomas:  { id: '0192f0aa-0000-7000-8000-000000000008', phone: '+59170000028', ci: '9990086', exp: 'LP', fullName: 'Tomás Apaza Huanca',
              business: 'abarrotes', kycScenario: 'pass', state: 'onboarding_stopped_at_ci_back' }, // ends in 8: one transient failure
  },
  orgUsers: {
    ana:    { id: '0192e0f1-0000-7000-8000-000000000001', org: 'bancoa', roles: ['loan_officer'], branch: '16JUL', label: 'Ana P.', email: 'ana.p@bancoa.example', officerCode: 'AP16JL' },
    raul:   { id: '0192e0f1-0000-7000-8000-000000000002', org: 'bancoa', roles: ['risk_manager'], label: 'Raúl R.', email: 'raul.r@bancoa.example' },
    lucia:  { id: '0192e0f1-0000-7000-8000-000000000003', org: 'bancoa', roles: ['lender_admin'], label: 'Lucía L.', email: 'lucia.l@bancoa.example' },
    marta:  { id: '0192e0f1-0000-7000-8000-000000000004', org: 'gremio', roles: ['gremio_promoter'], label: 'Marta G.', email: 'marta.g@gremio-demo.example' },
    revUno: { id: '0192e0f1-0000-7000-8000-000000000005', org: 'platform', roles: ['verification_reviewer'], label: 'Revisor 1', email: 'rev1@perfilalto.example' },
    revDos: { id: '0192e0f1-0000-7000-8000-000000000006', org: 'platform', roles: ['verification_reviewer'], label: 'Revisor 2', email: 'rev2@perfilalto.example' },
    sofia:  { id: '0192e0f1-0000-7000-8000-000000000007', org: 'platform', roles: ['support_agent'], label: 'Sofía S.', email: 'soporte1@perfilalto.example' },
    ivan:   { id: '0192e0f1-0000-7000-8000-000000000008', org: 'platform', roles: ['engineer'], label: 'Iván I.', email: 'ing1@perfilalto.example' },
    sara:   { id: '0192e0f1-0000-7000-8000-000000000009', org: 'platform', roles: ['security_officer'], securityOwner: true, label: 'Sara S.', email: 'seguridad1@perfilalto.example' },
    teo:    { id: '0192e0f1-0000-7000-8000-00000000000a', org: 'platform', roles: ['security_officer'], label: 'Teo T.', email: 'seguridad2@perfilalto.example' },
    clara:  { id: '0192e0f1-0000-7000-8000-00000000000b', org: 'platform', roles: ['compliance_officer'], label: 'Clara C.', email: 'cumplimiento@perfilalto.example' },
    pablo:  { id: '0192e0f1-0000-7000-8000-00000000000c', org: 'platform', roles: ['platform_admin'], label: 'Pablo P.', email: 'admin@perfilalto.example' },
    felix:  { id: '0192e0f1-0000-7000-8000-00000000000d', org: 'platform', roles: ['field_agent'], label: 'Félix F.', email: 'campo1@perfilalto.example' },
  },
  apiClients: {
    bancoaPilot: { clientId: 'bancoa-pilot', certCn: 'client-bancoa-pilot', requestKeyId: 'bancoa-req-2026', reportKeyId: 'bancoa-rep-2026',
      webhookUrl: 'https://localhost:3300/webhooks/perfilalto', allowedCidrs: ['127.0.0.1/32', '::1/128'] },
  },
} as const;
