'use strict';

/**
 * Проверка структурной целостности state machine записей. Не касается БД —
 * только константа `ALLOWED_TRANSITIONS` из модели Appointment. Тест
 * гарантирует, что при рефакторинге случайно не «разблокируют» прямой
 * прогресс жизненного цикла и не сломают терминальный статус Archived.
 *
 * Матрица включает «откаты», необходимые администратору/мастеру для
 * корректной работы выпадающего меню смены статуса (salon-enhancements
 * Requirements 6.1, 6.2): InService → Confirmed/Cancelled,
 * Completed → InService, Cancelled → Created. Эти обратные переходы
 * также проверяются ниже, чтобы случайная регрессия не отняла у роли
 * admin возможность откатить ошибочно проставленный статус.
 *
 * Соответствует требованиям 7.4, 8.1, 9.3, 12.3 и разделу «State machine»
 * документа design.md, а также salon-enhancements Requirements 6.x.
 */

const { expect } = require('chai');
const Appointment = require('../../src/models/Appointment');

describe('Appointment state machine (smoke)', function () {
  it('ALLOWED_TRANSITIONS включает все 7 статусов', function () {
    const keys = Object.keys(Appointment.ALLOWED_TRANSITIONS);
    expect(keys).to.include.members([
      'Created', 'Confirmed', 'InService', 'Rescheduled',
      'Completed', 'Cancelled', 'Archived',
    ]);
  });

  it('Created → Confirmed/Cancelled/Rescheduled', function () {
    expect(Array.from(Appointment.ALLOWED_TRANSITIONS.Created))
      .to.deep.equal(['Confirmed', 'Cancelled', 'Rescheduled']);
  });

  it('Archived — терминальный (пустой массив)', function () {
    expect(Array.from(Appointment.ALLOWED_TRANSITIONS.Archived))
      .to.deep.equal([]);
  });

  it('InService → Completed/Cancelled/Confirmed', function () {
    // Прямой переход InService→Completed остаётся обязательным.
    // Откаты InService→Cancelled/Confirmed нужны admin/master для исправления
    // ошибочно проставленных статусов через dropdown (salon-enhancements 6.1).
    expect(Array.from(Appointment.ALLOWED_TRANSITIONS.InService))
      .to.deep.equal(['Completed', 'Cancelled', 'Confirmed']);
  });

  it('Completed → Archived/InService', function () {
    // Архивация — основной выход из Completed. Откат Completed→InService
    // даёт администратору возможность отменить ошибочное завершение.
    expect(Array.from(Appointment.ALLOWED_TRANSITIONS.Completed))
      .to.deep.equal(['Archived', 'InService']);
  });

  it('Cancelled → Archived/Created', function () {
    // Архивация — основной выход из Cancelled. Откат Cancelled→Created
    // позволяет администратору восстановить ошибочно отменённую запись.
    expect(Array.from(Appointment.ALLOWED_TRANSITIONS.Cancelled))
      .to.deep.equal(['Archived', 'Created']);
  });

  it('Confirmed → InService/Cancelled/Rescheduled/Created', function () {
    // Прямые переходы Confirmed→InService/Cancelled/Rescheduled +
    // откат Confirmed→Created для отмены ошибочного подтверждения.
    expect(Array.from(Appointment.ALLOWED_TRANSITIONS.Confirmed))
      .to.deep.equal(['InService', 'Cancelled', 'Rescheduled', 'Created']);
  });

  it('Rescheduled → Confirmed/Cancelled/Created', function () {
    expect(Array.from(Appointment.ALLOWED_TRANSITIONS.Rescheduled))
      .to.deep.equal(['Confirmed', 'Cancelled', 'Created']);
  });
});
