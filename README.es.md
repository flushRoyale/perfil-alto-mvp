# Perfil Credit Bolivia: evaluación de crédito con permiso del cliente, para comerciantes (MVP)

*Las pantallas de la app usan el nombre de trabajo **Perfil Alto**.*

**English:** [README.md](README.md) · **Demostración en línea:** [flushroyale.github.io/perfil-alto-mvp](https://flushroyale.github.io/perfil-alto-mvp/) (copia estática de las páginas reales, en español e inglés)

> **Solo datos sintéticos. No es un producto lanzado.** Un MVP que muestra cómo una entidad financiera podría evaluar a
> comerciantes informales de El Alto, Bolivia, con los datos que el comerciante decide compartir. Cada acceso queda
> registrado y el comerciante lo ve. Los puntos regulatorios están **pendientes de revisión legal**.

<p align="center"><img src="docs/images/memo-page-1.png" width="420" alt="Informe de crédito, página 1"> <img src="docs/images/memo-page-3.png" width="420" alt="Informe de crédito, estados financieros"></p>

![Demostración: la comerciante comparte con su PIN, el panel de evaluación y el informe de crédito, y su registro de accesos](docs/images/es/demo.gif)

La interfaz está **en español por defecto** (el mercado real) y tiene un selector **ES / EN** en cada página. El
informe de crédito para el comité está en inglés.

## El problema

Las comerciantes de las ferias de El Alto venden miles de bolivianos al mes, mucho cobrado por QR, pero no tienen
boletas de pago ni estados financieros. El oficial de crédito visita el puesto con un cuaderno. La alternativa usual,
revisar el teléfono o comprar un puntaje, usa datos que la comerciante nunca eligió compartir. Perfil Alto convierte
sus propios registros en un perfil que comparte **con una entidad, para una solicitud, por 30 días**, y lo confirma con
su PIN. La entidad recibe lo que necesita para evaluar: flujo de caja, deudas e historial, en un informe que su comité
puede leer.

## Qué hace (la historia de la demostración)

1. **Perfil de la comerciante.** Juana vende comida preparada. Su perfil tiene 12 meses de cobros por QR verificados por
   Banco A (los meses de bloqueo de mayo y junio de 2026 se marcan, nunca se esconden), los costos de su negocio, los
   gastos de su casa, sus deudas y sus bienes. Cada dato dice de dónde viene: *Verificado* o *Declarado por ti*.
2. **Permiso con PIN.** Elige qué compartir con Banco A y confirma con su PIN y un código de un solo uso en su propio
   teléfono. El permiso queda en un registro encadenado por hash y ella recibe un comprobante firmado (Ed25519). Puede
   cancelarlo solo con su PIN; desde ese momento la página de la entidad responde 404.
3. **Panel de evaluación** (portal de la entidad). Abrir la solicitud queda registrado *antes* de leer cualquier dato.
   El motor arma el estado de resultados y el flujo de caja mensuales, un balance simple, **DSCR, deuda sobre ventas,
   variación de ventas (CV), estacionalidad, una prueba de estrés con ventas −20 %, cobertura de garantías e historial
   de pagos**, cada uno frente a la política de la entidad. Termina con una recomendación y un código de motivo
   sugerido; la decisión es del comité de crédito.
4. **Informe de crédito en PDF** («Descargar informe de crédito»): cinco páginas en inglés con el resumen y la
   recomendación, **las 5 C**, los estados financieros con cada supuesto escrito, los indicadores frente a la política,
   las condiciones, la prueba de estrés y las garantías, y una última página con **el registro del permiso y los
   accesos** de esa solicitud.
5. **Registro de accesos.** Juana ve cada vista y la descarga del informe en «Quién vio mis datos», casi en tiempo real.
6. **Panel de cartera** (gerente de riesgos, `/p/panel`): una cartera *simulada* de 50 créditos sintéticos, cada uno
   evaluado con el mismo motor, agrupados en niveles de riesgo internos por DSCR, con pérdida esperada = PD × LGD × EAD
   según supuestos impresos (2,8 % del saldo en la muestra). Es interno de la entidad; ningún cliente lo ve.

| Solicitante sintética | Recomendación de la herramienta | Por qué |
|---|---|---|
| Juana, comida preparada, 8 años | **Aprobar** Bs 10.000 / 12 meses / 18 % (cuota Bs 916,80) | DSCR 1,98 (≥ 1,25), DSCR con estrés 1,25 (≥ 1,00), deuda sobre ventas 12,3 %, CV 0,047, 12/12 cuotas a tiempo con Banco A |
| Juana pide Bs 20.000 | **Aprobar un monto menor**: Bs 14.500 | DSCR con estrés 0,80 < 1,00; capacidad calculada con los mínimos de la política |
| Mario, verduras y frutas | **Rechazar** (REJ_CAPACITY) | Los gastos de su casa superan lo que deja el negocio |
| Pedro, abarrotes | **Pedir información** | No declaró los gastos de su casa; no se puede medir su capacidad |

**Sin puntaje de crédito.** El informe es la **evaluación interna de la entidad sobre su propia solicitante**, hecha en
su portal con los datos que la solicitante aceptó compartir. Solo lo ve el personal autorizado de esa entidad y nunca
se devuelve a otras entidades. Los ahorros no se comparten nunca. (Pendiente de revisión legal: encuadre ASFI.)

<p align="center"><img src="docs/images/es/lender-dashboard-ratios.jpg" width="430" alt="Indicadores frente a la política"> <img src="docs/images/es/borrower-access-log.jpg" width="430" alt="Registro de accesos de la comerciante"></p>
<p align="center"><img src="docs/images/es/lender-portfolio-panel.jpg" width="700" alt="Cartera simulada: niveles de riesgo y pérdida esperada"></p>

## Arquitectura y seguridad (resumen)

- Un proceso Node 24 en TypeScript estricto, páginas renderizadas en el servidor (funcionan sin JavaScript) y
  PostgreSQL 18 dentro del proceso (PGlite) con seguridad por fila en cada tabla.
- Ocho módulos que no se importan entre sí y se comunican por contratos congelados.
- **El permiso no se puede falsificar ni saltar:** solo el rol de la propia cliente lo escribe, y solo con PIN y código
  atados al hash de exactamente lo que vio. Un teléfono nuevo espera 24 h; un equipo del personal nunca puede.
- **La entidad lee solo lo permitido y solo después de registrarlo:** la base de datos muestra una fila solo si el
  permiso cubre su tipo y nivel **y** la misma transacción ya escribió el acceso.
- **A prueba de alteraciones:** registros encadenados por hash con puntos de control firmados; comprobantes firmados.
- **Cifrado:** datos personales con AES-256-GCM y una llave por cliente (borrado criptográfico).

Los detalles técnicos, cómo correr la demostración y las pruebas están en el [README en inglés](README.md).

## Estado

**Construido (MVP, datos sintéticos):** los cinco módulos, el motor y el panel de evaluación, el informe de crédito, el
panel de cartera y la base de la fase A. 565 pruebas pasan, junto con los controles estáticos, la búsqueda de secretos
y la revisión de dependencias.

**Límites honestos:** cada persona, número y registro es sintético; «Banco A» es una entidad ficticia. Los puntos
legales y regulatorios (textos de permiso, el encuadre sin puntaje, normas de ASFI) están **pendientes de revisión
legal**. Sin auditoría de seguridad; no está desplegado.
