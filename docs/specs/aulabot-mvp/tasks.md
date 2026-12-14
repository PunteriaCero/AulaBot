# AulaBot MVP — Tareas de implementación

Estas tareas implementan únicamente el MVP acordado en [spec.md](./spec.md). El resto de la visión (bloques, código y periféricos posteriores) queda fuera de este desglose. Respetar [architecture.md](../../architecture.md) y el contrato de [protocol-and-schema.md](../../protocol-and-schema.md).

## T1. Extender esquema y contrato compartido

**Depende de:** ninguna.

- [ ] Agregar la acción `toggle_led` a los tipos y al esquema Zod, con `targetId` requerido.
- [ ] Validar que el destino exista y sea un periférico `led` con rol `actuator`.
- [ ] Permitir valores booleanos en `reading_changed` para sensores tipo botón, preservando comparaciones numéricas.
- [ ] Alinear `checkPin` con el contrato: GPIO34–39 son solo entrada, además de las restricciones existentes.
- [ ] Definir `get_config_hash` y el campo `configHash` en respuestas de `set_config`.
- [ ] Mantener `schemaVersion: "1.0"` para estas extensiones aditivas.
- [ ] Añadir pruebas de validación para trigger booleano y numérico, destino LED válido, destino inexistente/tipo incorrecto, pines GPIO34–39 y hash sin configuración.

**Criterio de aceptación:** TypeScript y firmware comparten el contrato documentado; configuraciones válidas del MVP se validan y las inválidas informan rutas de error.

## T2. Implementar manejo seguro de botón y LED en firmware

**Depende de:** T1.

- [ ] Implementar inicialización de GPIO26 como entrada activa-baja con pull-up interno.
- [ ] Implementar GPIO25 como salida para el LED, con estado inicial apagado.
- [ ] Aplicar antirrebote de 50 ms al evento estable de botón.
- [ ] Implementar `toggle_led` sobre el estado lógico del LED.
- [ ] Mantener lógica testeable sin `Arduino.h` en `lib/core`; aislar acceso GPIO en firmware Arduino.
- [ ] Añadir pruebas nativas para pulsación estable, rebote, estado inicial y alternancia.

**Criterio de aceptación:** una pulsación estable cambia el estado una vez; el rebote no genera alternancias adicionales y el LED inicia apagado al cargar/iniciar un proyecto nuevo.

## T3. Persistir biblioteca de proyectos local

**Depende de:** T1.

- [ ] Implementar almacenamiento persistente local para varios proyectos, incluido borrador incompleto.
- [ ] Implementar crear, continuar, renombrar y eliminar con confirmación.
- [ ] Guardar cambios automáticamente sin sobrescribir datos de otros proyectos.
- [ ] Implementar exportación/importación del contenedor `aulabot-project` versionado.
- [ ] Ante colisión de nombre, conservar ambos y solicitar/proponer otro nombre.
- [ ] Validar `Config` completo para enviar; permitir mantener y exportar borradores incompletos.
- [ ] Mantener separado `projectName` de `config.device.name`, inicializando ambos con el mismo valor.

**Criterio de aceptación:** los proyectos sobreviven a recargas y uso offline; importar/exportar preserva contenido sin reemplazos silenciosos.

## T4. Crear asistente de circuito y cableado seguro

**Depende de:** T1, T3.

- [ ] Crear flujo guiado que parte de un proyecto vacío y agrega botón y LED.
- [ ] Sugerir GPIO26 para botón y GPIO25 para LED, permitiendo selección alternativa.
- [ ] Validar cada elección mediante `checkPin`, conflictos y dirección; no escanear ni forzar GPIO.
- [ ] Mostrar diagrama e instrucciones de botón activo-bajo con pull-up interno y LED con resistencia en serie.
- [ ] Guardar cada paso del asistente automáticamente, aun si falta completar el circuito.

**Criterio de aceptación:** un pin inválido u ocupado bloquea el avance con una explicación corregible; los valores sugeridos no impiden elegir otro pin válido.

## T5. Implementar pruebas individuales de componentes

**Depende de:** T2, T4.

- [ ] Mostrar el estado del botón en vivo.
- [ ] Permitir encender/apagar manualmente el LED para diagnóstico.
- [ ] Presentar errores de periférico/comando no implementado sin mensajes de éxito falsos.
- [ ] Añadir pruebas unitarias y E2E para botón y control manual del LED.

**Criterio de aceptación:** se puede determinar por separado si la entrada del botón y la salida del LED funcionan antes de crear la automatización.

## T6. Construir simulador funcional con paridad del MVP

**Depende de:** T1, T2.

- [ ] Crear representación interactiva del botón y LED virtuales.
- [ ] Ejecutar el mismo `Config` y la misma semántica de automatización del caso físico.
- [ ] Aplicar estado inicial apagado y antirrebote lógico equivalente a 50 ms.
- [ ] Mantener el simulador aislado detrás de la abstracción común; no presentarlo como hardware conectado.
- [ ] Añadir fixtures/casos de conformidad compartidos para entradas y salidas observables.

**Criterio de aceptación:** cada caso de conformidad del MVP produce el mismo resultado observable en simulador y firmware.

## T7. Implementar formulario guiado de automatización

**Depende de:** T1, T4, T5, T6.

- [ ] Permitir una automatización en la UI del MVP, sin limitar la capacidad futura del esquema.
- [ ] Guiar la creación de “cuando botón presionado → alternar LED” con opciones filtradas por componentes existentes.
- [ ] No precrear la regla al empezar el proyecto.
- [ ] Guardar `authoringMode: "form"` y acción `toggle_led` en el mismo `Config`.
- [ ] Mostrar/editar el estado habilitado de la regla.

**Criterio de aceptación:** la regla creada por el formulario se valida, persiste en el proyecto y ejecuta igual en simulador y ESP32.

## T8. Implementar configuración, hash y ejecución autónoma en firmware

**Depende de:** T1, T2.

- [ ] Implementar `set_config` con validación, escritura temporal y reemplazo atómico de `/config.json`.
- [ ] Dejar la automatización pausada luego de `set_config`; `safe_mode:false` inicia/reanuda y `safe_mode:true` pausa.
- [ ] Calcular SHA-256 sobre los bytes compactos exactos persistidos; devolver la huella en `set_config`.
- [ ] Implementar `get_config_hash` sin devolver el contenido de la configuración.
- [ ] Tras reinicio, cargar la última configuración válida y reanudar automatizaciones habilitadas.
- [ ] Mantener la ejecución independiente de la conexión serie.
- [ ] Añadir pruebas nativas/firmware para errores de validación, escritura fallida, hash, pausa, reinicio y autonomía.

**Criterio de aceptación:** el archivo anterior se conserva ante fallo de escritura; hash y contenido corresponden; desconectar USB no detiene la automatización.

## T9. Implementar flujo físico y compatibilidad Web Serial

**Depende de:** T1, T8.

- [ ] Abrir puerto desde una acción del usuario a 115200 baud y mantener DTR/RTS inactivos.
- [ ] Verificar `ping` y `get_status`; distinguir puerto abierto de firmware listo y de configuración sincronizada.
- [ ] Comparar el hash local con `get_config_hash`; mostrar sincronizada, pendiente o no verificable.
- [ ] Bloquear envío ante versión/schema incompatible y enlazar al paso de actualización.
- [ ] Mostrar resumen y pedir confirmación antes de reemplazar la configuración activa.
- [ ] Enviar `set_config`; no iniciar automáticamente. Ofrecer controles separados para iniciar y pausar.
- [ ] Conservar el estado local y comunicar errores/timeout sin falsos positivos.

**Criterio de aceptación:** solo se muestra sincronización si los hashes coinciden; la configuración local nunca se modifica por un envío fallido o exitoso.

## T10. Implementar flasheo web con artefacto offline

**Depende de:** T9.

- [ ] Generar y versionar un binario de firmware compatible y empaquetarlo con la PWA para uso offline.
- [ ] Añadir paso explícito de instalación/actualización, revisión de placa, progreso y confirmación.
- [ ] Usar `esptool-js` sobre Web Serial; no flashear automáticamente al detectar incompatibilidad.
- [ ] Preservar LittleFS por defecto; si se requiere borrado, advertir, pedir confirmación y conservar el proyecto local para restaurarlo.
- [ ] Si falla el modo de arranque, instruir cómo mantener BOOT y permitir reintento manual.
- [ ] Al completar, reconectar, consultar versión y volver al proyecto; no enviar ni iniciar automáticamente.
- [ ] Añadir pruebas de estados de error y un procedimiento HIL para validar en ESP32.

**Criterio de aceptación:** el firmware se instala desde la PWA sin internet, los fallos no provocan reintentos infinitos y los datos no se borran sin confirmación.

## T11. Completar experiencia offline y portabilidad

**Depende de:** T3, T6, T10.

- [ ] Cachear los recursos necesarios de la PWA, simulador y firmware para uso offline después de la instalación/carga inicial.
- [ ] Probar CRUD, guardado automático, importación/exportación y simulador con la red deshabilitada.
- [ ] Probar que una importación inválida o duplicada no altere proyectos existentes.

**Criterio de aceptación:** sin internet se puede abrir la biblioteca, continuar proyectos, usar el simulador y preparar/flashear el firmware empaquetado.

## T12. Validar MVP de extremo a extremo

**Depende de:** T5, T7, T8, T9, T10, T11.

- [ ] Añadir E2E del recorrido guiado completo en modo simulador.
- [ ] Probar transferencia, hash, inicio/pausa y reinicio en hardware compatible.
- [ ] Ejecutar typecheck, pruebas unitarias, nativas de firmware y E2E.
- [ ] Documentar requisitos de navegador/placa y pasos de recuperación de firmware.

**Criterio de aceptación:** un alumno completa el flujo en simulador y hardware sin terminal, puede guardar/exportar el proyecto y comprende el estado de la placa.
