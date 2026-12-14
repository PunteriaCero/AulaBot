# AulaBot MVP — Tareas de implementación

Estas tareas implementan únicamente el MVP acordado en [spec.md](./spec.md). El resto de la visión (bloques, código y periféricos posteriores) queda fuera de este desglose. Respetar [architecture.md](../../architecture.md) y el contrato de [protocol-and-schema.md](../../protocol-and-schema.md).

## T1. Extender esquema y contrato compartido

**Depende de:** ninguna.

- [x] Agregar la acción `toggle_led` a los tipos y al esquema Zod, con `targetId` requerido.
- [x] Validar que el destino exista y sea un periférico `led` con rol `actuator`.
- [x] Permitir valores booleanos en `reading_changed` para sensores tipo botón, preservando comparaciones numéricas.
- [x] Alinear `checkPin` con el contrato: GPIO34–39 son solo entrada, además de las restricciones existentes.
- [x] Definir `get_config_hash` y el campo `configHash` en respuestas de `set_config`.
- [x] Mantener `schemaVersion: "1.0"` para estas extensiones aditivas.
- [x] Añadir pruebas para triggers, destino LED, pines seguros y hash vacío.

**Criterio de aceptación:** TypeScript y firmware comparten el contrato documentado; configuraciones válidas del MVP se validan y las inválidas informan rutas de error.

## T2. Implementar manejo seguro de botón y LED en firmware

**Depende de:** T1.

- [x] Implementar inicialización configurable, con GPIO0 sugerido como entrada activa-baja con pull-up interno (BOOT en muchas placas ESP32 DevKit/WROOM; pin de arranque).
- [x] Implementar GPIO2 sugerido para el LED integrado en placas compatibles, con estado inicial apagado y advertencia de pin de arranque.
- [x] Aplicar antirrebote configurable (50 ms por defecto) al evento estable de botón.
- [x] Implementar `toggle_led` sobre el estado lógico del LED.
- [x] Mantener lógica testeable sin `Arduino.h` en `lib/core`; aislar acceso GPIO en firmware Arduino.
- [x] Añadir pruebas nativas para pulsación estable, rebote y alternancia.

**Criterio de aceptación:** una pulsación estable cambia el estado una vez; el rebote no genera alternancias adicionales y el LED inicia apagado al cargar/iniciar un proyecto nuevo.

## T3. Persistir biblioteca de proyectos local

**Depende de:** T1.

- [x] Implementar almacenamiento persistente local para varios proyectos, incluido borrador incompleto.
- [x] Implementar crear, continuar, renombrar y eliminar con confirmación.
- [x] Guardar cambios automáticamente sin sobrescribir datos de otros proyectos.
- [x] Implementar exportación/importación del contenedor `aulabot-project` versionado.
- [x] Ante colisión de nombre, conservar ambos y proponer un nombre nuevo.
- [x] Validar `Config` completo para enviar; permitir mantener y exportar borradores incompletos.
- [x] Mantener separado `projectName` de `config.device.name`, inicializando ambos con el mismo valor.

**Criterio de aceptación:** los proyectos sobreviven a recargas y uso offline; importar/exportar preserva contenido sin reemplazos silenciosos.

## T4. Crear asistente de circuito y cableado seguro

**Depende de:** T1, T3.

- [x] Crear flujo guiado que parte de un proyecto vacío y agrega botón y LED.
- [x] Sugerir GPIO0 para botón y GPIO2 para LED integrado en placas compatibles, permitiendo selección alternativa y advirtiendo sobre pines de arranque.
- [x] Validar cada elección mediante `checkPin`, conflictos y dirección; no escanear ni forzar GPIO.
- [x] Mostrar diagrama e instrucciones de botón activo-bajo con pull-up interno y LED con resistencia en serie.
- [x] Guardar los pasos del asistente automáticamente, aun si falta completar el circuito.

**Criterio de aceptación:** un pin inválido u ocupado bloquea el avance con una explicación corregible; los valores sugeridos no impiden elegir otro pin válido.

## T5. Implementar pruebas individuales de componentes

**Depende de:** T2, T4.

- [x] Mostrar el estado del botón bajo demanda por serie.
- [x] Permitir encender/apagar manualmente el LED para diagnóstico.
- [x] Presentar errores de periférico/comando no implementado sin mensajes de éxito falsos.
- [x] Añadir pruebas E2E de lectura del botón y control manual del LED con transporte virtual interno.

**Criterio de aceptación:** se puede determinar por separado si la entrada del botón y la salida del LED funcionan antes de crear la automatización.

## T6. Simulador funcional (retirado del alcance)

El simulador funcional botón/LED y la conexión de placa virtual se retiraron del producto por decisión de alcance. `VirtualSerialTransport` se conserva exclusivamente como infraestructura interna de pruebas automatizadas.

## T7. Implementar formulario guiado de automatización

**Depende de:** T1, T4, T5.

- [x] Permitir una automatización en la UI del MVP, sin limitar la capacidad futura del esquema.
- [x] Guiar la creación de “cuando botón presionado → alternar LED” con opciones filtradas por componentes existentes.
- [x] No precrear la regla al empezar el proyecto.
- [x] Guardar `authoringMode: "form"` y acción `toggle_led` en el mismo `Config`.
- [x] Mostrar/editar el estado habilitado de la regla.

**Criterio de aceptación:** la regla creada por el formulario se valida, persiste en el proyecto y ejecuta en una ESP32 compatible.

## T8. Implementar configuración, hash y ejecución autónoma en firmware

**Depende de:** T1, T2.

- [x] Implementar `set_config` con validación, escritura temporal, respaldo y reemplazo recuperable de `/config.json`.
- [x] Dejar la automatización pausada luego de `set_config`; `safe_mode:false` inicia/reanuda y `safe_mode:true` pausa.
- [x] Calcular SHA-256 sobre los bytes compactos persistidos; devolver la huella en `set_config`.
- [x] Implementar `get_config_hash` sin devolver el contenido de la configuración.
- [x] Tras reinicio, cargar la última configuración válida y reanudar automatizaciones habilitadas.
- [x] Mantener la ejecución independiente de la conexión serie.
- [x] Añadir pruebas nativas para validación, fallo de escritura, hash, pausa y antirrebote.

**Criterio de aceptación:** el archivo anterior se conserva ante fallo de escritura; hash y contenido corresponden; desconectar USB no detiene la automatización.

## T9. Implementar flujo físico y compatibilidad Web Serial

**Depende de:** T1, T8.

- [x] Abrir puerto desde una acción del usuario a 115200 baud y mantener DTR/RTS inactivos.
- [x] Verificar `ping` y `get_status`; distinguir puerto abierto de firmware listo y de configuración sincronizada.
- [x] Comparar el hash local con `get_config_hash`; mostrar sincronizada, pendiente o no verificable.
- [x] Bloquear envío ante versión/schema incompatible y ofrecer el paso de actualización.
- [x] Pedir confirmación antes de reemplazar la configuración activa.
- [x] Enviar `set_config`; no iniciar automáticamente. Ofrecer controles separados para iniciar y pausar.
- [x] Conservar el estado local y comunicar errores/timeout sin falsos positivos.

**Criterio de aceptación:** solo se muestra sincronización si los hashes coinciden; la configuración local nunca se modifica por un envío fallido o exitoso.

## T10. Implementar flasheo web con artefacto offline

**Depende de:** T9.

- [x] Generar y empaquetar imágenes de firmware durante el build para uso offline.
- [x] Añadir paso explícito de instalación/actualización, detección de chip, progreso y confirmación.
- [x] Usar `esptool-js` sobre Web Serial; no flashear automáticamente al detectar incompatibilidad.
- [x] Preservar LittleFS por defecto y mantener los proyectos locales.
- [x] Si falla el modo de arranque, instruir cómo mantener BOOT y permitir reintento manual.
- [x] Al completar, reconectar y consultar versión en la pantalla de firmware; no enviar ni iniciar automáticamente.
- [ ] Añadir pruebas de estados de error y un procedimiento HIL para validar en ESP32.

**Criterio de aceptación:** el firmware se instala desde la PWA sin internet, los fallos no provocan reintentos infinitos y los datos no se borran sin confirmación.

## T11. Completar experiencia offline y portabilidad

**Depende de:** T3, T10.

- [x] Cachear los recursos necesarios de la PWA y firmware para uso offline después de la instalación/carga inicial.
- [ ] Probar CRUD, guardado automático e importación/exportación con la red deshabilitada.
- [ ] Probar que una importación inválida o duplicada no altere proyectos existentes.

**Criterio de aceptación:** sin internet se puede abrir la biblioteca, continuar proyectos y preparar/flashear el firmware empaquetado.

## T12. Validar MVP de extremo a extremo

**Depende de:** T5, T7, T8, T9, T10, T11.

- [x] Añadir E2E del recorrido guiado y de sincronización con transporte virtual interno; no se presenta como funcionalidad de usuario.
- [ ] Probar transferencia, hash, inicio/pausa y reinicio en hardware compatible.
- [x] Ejecutar typecheck, pruebas unitarias, nativas de firmware y E2E.
- [x] Documentar requisitos de navegador/placa y pasos de recuperación de firmware.

**Criterio de aceptación:** un alumno completa el flujo con una ESP32 compatible sin terminal, puede guardar/exportar el proyecto y comprende el estado de la placa.

## T13. Completar diagnóstico y mantenimiento del dispositivo

**Depende de:** T9, T10.

- [x] Simplificar el encabezado con estados visuales y tooltips, controles Conectar/Desconectar e información/historial.
- [x] Mostrar versiones, estado y configuración instalada completa mediante `get_config`.
- [x] Mover el flasheo a una pantalla dedicada con guía, progreso y verificación posterior; reutilizar el puerto conectado y no volver a abrir el selector de dispositivo.
- [x] Registrar comunicación serie de texto y progreso de flasheo durante la sesión, con limpiar/exportar y redacción de la contraseña Wi-Fi.
- [x] Añadir pruebas focalizadas de transporte, lectura de configuración, estados e historial.
- [x] Actualizar SPEC y contrato/documentación del protocolo.

**Criterio de aceptación:** la información del dispositivo y la comunicación pueden consultarse desde la PWA; el envío del proyecto sigue limitándose a la configuración y no activa el flasheo.
