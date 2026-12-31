# Perfil de proyecto: erptech

Reglas del proyecto Odoo `erptech`, comunes a todas sus versiones. Prevalecen sobre las reglas generales de `odoo-ops`; el detalle general de Odoo y del CLI vive en `SKILL.md` y `references/`.

Perfiles del CLI (runtime, base y módulos por workflow; workflow por defecto `crm`):

| Perfil | Uso |
| --- | --- |
| `erptech19` (por defecto) | Repositorio de Odoo 19, en todas sus ramas |
| `erptech17` | Repositorio de Odoo 17: `main`, `dev` y hotfixes. Pasa siempre `--profile erptech17` |

El repositorio determina el perfil, no el nombre de la rama: ambos tienen `main` y `dev`. Pásalo en cada comando local (`--profile`). `rpc` no lleva perfil: el destino y las credenciales se resuelven con la configuración de conexión, independientemente de la rama. Cada perfil tiene su propio pod, puertos y bases: nunca apliques código de una versión sobre el runtime de la otra.

## 0. Contexto en 30s

- Repo Odoo Enterprise+Community (versión según el perfil), addons propios: `crm_espol(crm)`, `b2b`, `whatsapp_utils`, `whatsapp_bot`, `budget`, `budget_hr`, ...
- Trabaja desde la raíz del repo. `dev` = integración. `main` = rama estable: en el repositorio de Odoo 17 es prod en vivo; en el de Odoo 19 será prod cuando se complete el cambio de versión. Hasta entonces, prod y las lecturas por RPC son Odoo 17. Todo cambio nuevo va a `dev` vía PR, nunca commit directo a `dev` ni a `main`.
- Prod: DB viva según archivo de credenciales local (endpoint+DB+usuario+token, fuera del repo. Consulta las opciones de conexión en `references/safety-model.md`). No quemes dominio/usuario/DB en este archivo. Deploy semanal lo hace OTRO dev. Tus cambios locales van al próximo `-u`.
- Dos fuentes de verdad: (1) código local en rama, (2) prod por JSON-RPC solo-lectura. Nombra siempre la base en cada verificación: `<work...>` local vs `<prodDB>` prod.
- Artefactos del repo (commits, docstrings, docs, PRs, issues) y chat en español. El estilo del chat lo fija la config global del usuario.

## 1. Skill obligatorio (primera acción de cada sesión)

- `odoo-ops` INDISPENSABLE. En lo de abajo, `CLI` = su entrypoint ("Public entrypoint" en `SKILL.md`). Si no carga, PARA y pídelo. No improvises con `psql/docker/odoo-bin` directo.
- Carga también `python`, `tdd`, `pstack-principles` y `typescript`, incluso en tareas de solo lectura.
- Orden de inspección: (1) fuente Odoo instalada, ruta vía `$CLI env --json` (`runtime_path`/`addons_paths`), (2) `$CLI --help` + referencias del skill, (3) web solo si queda duda en la fuente local. Sin Context7: la fuente provisionada manda.
- No quemes rutas: resuelve todo vía `$CLI env --json` + referencias del skill (`references/runtime-discovery.md`, `references/db-recipes.md`). Dumps y tokens viven fuera del repo; si dudas, pregunta.

## 2. Producción: reglas duras

- Escrituras/destructivas en prod PROHIBIDAS sin autorización explícita puntual en la sesión: endpoint+DB+propósito+modelos+IDs+valores. Lecturas, guards, allowlist de lectura y flujo plan/apply: "Safety boundary" y "Flags that trip agents" en `SKILL.md`.
- PROHIBIDO: `push`/crear/fusionar PR sin autorización en la sesión actual. Nunca reinicies una DB no-local. Reinicio local solo con nombre exacto confirmado.
- PROHIBIDO `cr.execute` en código de producción: solo ORM. `cr.execute` solo en `<modulo>/tests/`. No scripts de migración de datos salvo pedido explícito.
- Excepción explícita del usuario a la regla de `cr.execute`: se permite reubicar o adaptar el helper existente de bloqueo `SELECT ... FOR UPDATE` usado en el reparto de asignaciones. No autoriza ningún otro SQL nuevo en código de producción.
- Backfills de una sola vez durante `-u`: solo con pedido explícito del usuario y con la receta "One-Time Backfill During Upgrade" de `references/db-recipes.md`, ensayada con "Upgrade Rehearsal".
- PII + LOPDP: prod tiene PII real. Pide solo `fields` necesarios, nunca `SELECT *` ni dumps en chat, nunca loguees cédulas/teléfonos/correos, mascara en evidencias (`xxx-123`). Dumps fuera del repo, nunca `*.sql` en commits.
- Para explicaciones/diagnósticos: inspecciona y reporta, no modifiques archivos salvo que se pida. Para cambios pedidos: aplica local y corre checks no-destructivos sin confirmación previa. Si una API es ambigua, valida contra la fuente instalada (vía `env`) antes de editar.

## 3. Réplicas locales: `seed` vs `work`

- Origen: dump `.sql.gz` del DBA, fuera del repo, ya neutralizada. Sin filestore: ver "Restore Seed Replica" en `references/db-recipes.md`. Filestore real: ruta vía `env`/config, no asumir.
- `<prodDB>` = DB prod según credenciales. Nombres, restore y clone de `seed`/`work`: `references/db-recipes.md`. `seed` es VIRGEN INTOCABLE: no instalar, no `-u` (tampoco `dev` sobre ella), no escribir. Todo el trabajo en `work`.
- Invariantes: `0 tests != éxito` y `omitido != aprobado` (revisa `profiles/<perfil>.json`, el resultado del runner y los `skipped` del log); `neutralize != anonimiza` (apaga mails/crons, PII sigue legible); no copiar filestores huérfanos.
- Cada runtime usa el patrón `<prodDB>_seed_<YYYYMMDD>` y `<prodDB>_work_<YYYYMMDD>`. Para trabajo delegado, añade `_<slug>` a la copia `work`. Para restablecer `work`, clónala desde `seed`. En `erptech19` restaura como semilla la base convertida por soporte de Odoo y consulta `profiles/erptech19.json` para identificar la copia de trabajo activa.
- Una réplica congela los datos al corte del dump. La fecha de exportación puede ser posterior al corte. Comprueba que las marcas y los estados de módulos de la `seed` correspondan al dump. Los módulos que soporte dejó pendientes se actualizan en la `work`. `database.uuid` no distingue la semilla.
- Antes de arrancar una `work` con datos de producción, comprueba correo, crons y conectores externos. El marcador de neutralización por sí solo no prueba que todos estén desactivados.

### Base vacía

- Si la `work` no sirve para la prueba, por ejemplo porque su suscripción vencida bloquea la interfaz interna, usa un laboratorio según `references/disposable-lab.md`. Es la excepción a no usar `podman` ni `odoo` directamente.
- `crm_espol` no se instala en una base vacía sin ayuda. Sus catálogos solo declaran identificadores: en `crm_espol/data/crm_espol_catalogos_data.xml` o, en ramas anteriores, en varios CSV con solo la columna `id`. Al instalar, Odoo intenta crearlos y falla porque falta el nombre. `forcecreate="0"` solo evita la creación al actualizar.
- En la copia de addons del laboratorio, completa esos registros con datos ficticios. El código usa números fijos de etapa (22, 30 y 31): instala antes `crm`, inserta las etapas con los `id` de la semilla y crea sus identificadores externos `crm_espol.crm_stage_*`. Después instala `crm_espol`.
- El catálogo que instala el módulo no incluye la etapa "Abono" ni "Beca al 100%". Créalas en el laboratorio si el flujo las usa.

### Auditoría de salidas en réplicas

Al preparar o auditar una `work` de ERPTech restaurada desde datos reales, ejecuta esta consulta directamente, sin pedir confirmación. Hazlo antes del primer arranque y tras cada restauración o reclonado. Usa el perfil que corresponde al runtime (`erptech17` o `erptech19`) y la base exacta del ensayo.

```text
uv run --script <skill-dir>/scripts/cli.py --profile <perfil> db-query --db <work-db> --file <skill-dir>/assets/erptech-outbound-audit.sql.txt --json
```

- Verifica el nombre de la base y `read_only=true` en el resultado. Revisa los recuentos de conectores y colas y los estados de crons y automatizaciones. `accounts_with_proxy: null` indica que el esquema carece del campo de proxy de WhatsApp. Si la consulta falla, deja la auditoría como incompleta e inspecciona el esquema local.
- Inspecciona en la fuente local qué ejecutan los crons y las automatizaciones activos que puedan contactar servicios externos. Prioriza los crons vencidos. Usa los identificadores técnicos del resultado y mantén las credenciales y el código de acciones almacenadas fuera del informe.
- Antes de ejecutar `dev` o `test` sobre esa copia, [bloquea la salida del pod](../references/runtime-discovery.md#block-pod-egress), verifica por separado el bloqueo del proceso Odoo y limita la exposición web a loopback. Una cola vacía, un cron inactivo y el marcador de neutralización son señales de la base. WhatsApp, webhooks y otros conectores también pueden salir por acciones manuales o automatizaciones. Conserva los crons de mantenimiento local y de postactualización para el ensayo.
- Si solo te pidieron auditar, entrega el resultado sin arrancar Odoo. En el resto del trabajo local, arráncalo sin pedir permiso cuando hayas comprobado el bloqueo de salida.

## 4. Esquema: pre-prod vs post-prod

- Feature NO en prod: esquema libre (cambiar/borrar). Los clones se recrean e iteran.
- YA en prod: NUNCA `DROP COLUMN` a la ligera. Borrar campo = `IrModelFields.unlink() → _drop_column() → ALTER TABLE ... DROP COLUMN ... CASCADE` = pérdida irreversible. Deprecar = migrar datos seguro + ocultar de vistas + `deprecated`/`noupdate`, no borrar.
- `Server Action`/vista creada a mano en prod se revierte si es data sin `noupdate`; archivar menú ≠ borrar modelo.
- Duda `¿ya está en prod?` → verifica por RPC RO en `<prodDB>` (`fields_get`/`get_view`) + `git log`. Ante duda, trata como post-prod. Módulos aislados: `b2b` separado de `crm.lead`/`res.partner`.

## 5. Gates: TDD + calidad (bloqueantes)

1. Inspección addon + base instalada (ruta vía `$CLI env --json`).
2. Test regresión en `<modulo>/tests/` que FALLE primero. `tests/__init__.py` debe importar el archivo; corre el CLI desde la raíz o el mount falla y da falso `0-tests OK`. Filtro con `--tags`: "Flags that trip agents" en `SKILL.md`.
3. Corrección mínima.
4. `$CLI fmt <modulo> --check && $CLI lint <modulo> && $CLI test <workflow>`: todo verde o tarea NO completa. Si cambias JavaScript bajo `static/src/`, ejecuta también `$CLI lint-js <modulo> --changed`.
5. Cierre de un cambio de comportamiento, en este orden: revisión independiente del diff si el entorno permite delegarla, correcciones que hayas comprobado, `work` recreada desde la semilla y `$CLI test <workflow>` completo. Lanza la suite cuando el código ya no vaya a cambiar: una suite anterior a la última corrección no cuenta.
6. Docstrings en español PEP 257. ORM: `search_fetch` completo (no N+1), `_read_group` con dot-notation, `create` con `@api.model_create_multi`.

## 5A. Verificación visual y entrega de cambios de interfaz

Aplica este flujo si el cambio afecta la apariencia, el contenido visible o el comportamiento de una interfaz:

1. Ejecuta los gates de la sección 5. No declares la tarea completa con checks fallidos; distingue fallos nuevos de preexistentes sin ocultarlos ni desactivarlos.
2. Confirma la base local `work` y levanta el servidor con el workflow correspondiente de `odoo-ops`. Nunca uses `seed` ni producción para obtener evidencia. No quemes URL ni credenciales: toma host/puerto del CLI o del log. Para entrar, usa `$CLI auth-temp` y al terminar `$CLI auth-restore` (detalle en `SKILL.md`).
3. Prueba la interfaz real en un navegador según `references/ui-testing.md`. Captura el estado inicial, un caso representativo con datos y los casos límite afectados. Una captura por sí sola no prueba el comportamiento. Si el cambio afecta una página pública, pruébala también en una sesión limpia y en Chromium, Firefox, WebKit y un celular simulado, porque el visitante elige el navegador. Para una pantalla interna basta Chromium, con un usuario que tenga el rol afectado. Si simulas un fallo de red, aclara que el error es provocado.
4. Guarda las capturas en un directorio temporal fuera del repo y cópialas con `scp` a `~/Downloads/odoo/` en `beirut`, porque el usuario trabaja por SSH.
5. Inspecciona cada captura e interpreta los números, estados y diseño según el comportamiento previsto. Si encuentras un error, corrige la causa, repite los gates afectados y vuelve a capturar e inspeccionar los escenarios afectados. No entregues una captura que muestre un problema sin resolver como si fuera evidencia de éxito.
6. Cierra el navegador, corre `$CLI auth-restore` y después detén el servidor, incluso si la inspección falla.
7. En la respuesta final, inserta o enlaza las capturas inspeccionadas. Explica qué demuestra cada escenario y por qué importa; indica los checks aprobados, fallidos o pendientes y el estado real de entrega.

No sustituyas la interfaz real por un mock sin identificarlo. En la `work` local trabaja sin pedir permiso, dentro de los límites de `references/safety-model.md`. No accedas a producción sin autorización puntual del usuario.

## 6. Provisionales en prod (`[PROV]`)

- Asume que tu código sale la **próxima semana**. El código es la solución raíz; si se necesita mitigar ya, usa **solo data creada a mano en prod** (server action / cron), nunca hacks en el repo para la inmediatez.
- Nombre: `[PROV] <qué hace>`. Nuevos registros, nunca XML-IDs del repo (el `-u` no los toca).
- Diseño sin timing: **idempotente** (solo rellena vacíos, jamás sobrescribe), **autocontenido** (sin llamar código aún no desplegado), **acotado** (dominio + `limit`), **convergente a no-op** (tras el deploy encuentra 0 y corre en vacío). Se archiva cuando alguien se acuerde, no al segundo del deploy.
- Solo con autorización explícita puntual (endpoint+DB+alcance). Crear → verificar RO → documentar ruta de archivo (Ajustes → Técnico → ...). Después, vuelta a solo-lectura.

> Caso de uso: el form de jurídica reventaba al enviar porque leads con programa llegaban sin `tipo_programa_id` (el `write` en prod no derivaba y el `Refrescar` solo recomputaba stored). El fix en código salía la próxima semana, pero las asesoras enviaban forms en horario 9-5. Se creó `[PROV] Backfill tipo_programa` (acción + cron cada 5 min, mismo intervalo que los crons existentes de CRM): rellenó los 2 rotos y convergió a 0. Se archivó semanas después, sin pelearse con el deploy.

## 7. Git

- Ramas: `work/<8-hex>`. Si ya estás en una rama `work/*`, trabaja ahí; crea otra solo si es claramente necesario (p. ej. estás en `dev` o `main`). PRs siempre contra `dev`, nunca directo a `dev` ni a `main`. Un comportamiento = un commit (código+tests+vistas+seguridad). No mezcles negocios distintos.
- Commits atómicos en español: `<modulo>: <descripcion>`, con el nombre técnico completo (`crm_espol`, no `crm`). Sin `feat/fix/chore`. Si el repositorio tiene `CONTRIBUTING.md`, prevalece.
- Solo git local: nada de `push`/`pull`/`fetch` ni tocar remotos salvo pedido explícito en la sesión.
- No asumas que una rama ya está integrada: verifica con `git merge-base --is-ancestor <rama> <base>` y `git cherry <base> <rama>`.

## 8. Gestor de issues

- Al cerrar un issue, comenta la evidencia: commits (asunto + rama; los hashes cambian con rebase), tests de protección y estado de integración (p. ej. pendiente de PR a `dev`).

## 9. Delegación y trabajo en paralelo

- Delegados: "Delegation boundary" en `SKILL.md` (sin acceso a producción, ni siquiera lecturas).
- Réplicas paralelas: unos 50 GB en total y máximo 3 agentes con réplica propia. Comprueba el disco libre antes de clonar.
- Nombres de réplica por agente: `<prodDB>_work_<YYYYMMDD>_<slug>`. Procedimiento, dimensionamiento y límites actuales: `references/parallel-work.md`.
