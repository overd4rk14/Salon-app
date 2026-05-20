#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Сборка пояснительной записки к курсовой работе по АИС
«Салон-парикмахерская» в формате .docx.

Структура документа повторяет образец «Электронное_личное_дело_студента»
(см. /home/ubuntu/attachments/.../_____+3.docx), но содержание адаптировано
под предметную область «Салон-парикмахерская» и фактическую кодовую базу
проекта overd4rk14/Salon-app (Node.js + Express + Pug + MySQL).

Запуск:
    python3 scripts/build_explanatory_note.py [output_path]

По умолчанию пишет в docs/explanatory_note.docx.
"""
from __future__ import annotations

import sys
from pathlib import Path

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Cm, Pt
from docx.oxml.ns import qn
from docx.oxml import OxmlElement


# --------------------------------------------------------------------------- #
# Низкоуровневые помощники форматирования
# --------------------------------------------------------------------------- #

FONT_NAME = "Times New Roman"
FONT_SIZE = Pt(14)
LINE_SPACING = 1.5
INDENT = Cm(1.25)


def _set_default_font(doc: Document) -> None:
    """Унифицирует шрифт всех стилей: Times New Roman, 14, межстрочный 1.5."""
    for style in doc.styles:
        if not hasattr(style, "font"):
            continue
        font = style.font
        if font is not None:
            font.name = FONT_NAME
            font.size = FONT_SIZE
        # Подставляем шрифт для кириллицы (rFonts cs/eastAsia).
        if style.element is not None:
            rpr = style.element.find(qn("w:rPr"))
            if rpr is None:
                continue
            rfonts = rpr.find(qn("w:rFonts"))
            if rfonts is None:
                rfonts = OxmlElement("w:rFonts")
                rpr.append(rfonts)
            for attr in ("w:ascii", "w:hAnsi", "w:cs", "w:eastAsia"):
                rfonts.set(qn(attr), FONT_NAME)


def _styled_paragraph(
    doc: Document,
    text: str = "",
    *,
    align=WD_ALIGN_PARAGRAPH.JUSTIFY,
    bold: bool = False,
    indent: bool = True,
    size: int | None = None,
    spacing_after: int | None = None,
):
    p = doc.add_paragraph()
    p.alignment = align
    pf = p.paragraph_format
    pf.line_spacing = LINE_SPACING
    if indent and align == WD_ALIGN_PARAGRAPH.JUSTIFY:
        pf.first_line_indent = INDENT
    if spacing_after is not None:
        pf.space_after = Pt(spacing_after)
    if text:
        run = p.add_run(text)
        run.font.name = FONT_NAME
        run.font.size = Pt(size) if size else FONT_SIZE
        run.bold = bold
    return p


def heading_centered(doc: Document, text: str, *, size: int = 14) -> None:
    """Заголовок верхнего уровня: жирный, по центру, в верхнем регистре."""
    _styled_paragraph(
        doc, text.upper(), align=WD_ALIGN_PARAGRAPH.CENTER,
        bold=True, indent=False, size=size, spacing_after=12,
    )


def subheading(doc: Document, text: str, *, size: int = 14) -> None:
    """Подзаголовок (например, 3.1, 3.2, …): жирный, выравнивание по левому краю."""
    _styled_paragraph(
        doc, text, align=WD_ALIGN_PARAGRAPH.LEFT, bold=True,
        indent=False, size=size, spacing_after=6,
    )


def body(doc: Document, text: str) -> None:
    _styled_paragraph(doc, text)


def bullet(doc: Document, text: str) -> None:
    """Маркированный пункт. Используем неразрывный «—» в начале строки —
    в Word-образце именно такой стиль (см. раздел 3.3 эталона)."""
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    pf = p.paragraph_format
    pf.line_spacing = LINE_SPACING
    pf.left_indent = Cm(0.6)
    pf.first_line_indent = Cm(0)
    run = p.add_run("— " + text)
    run.font.name = FONT_NAME
    run.font.size = FONT_SIZE


def add_table(doc: Document, header: list[str], rows: list[list[str]], caption: str) -> None:
    """Подписанная таблица в стиле «Таблица N.M — название»."""
    cap = _styled_paragraph(
        doc, caption, align=WD_ALIGN_PARAGRAPH.LEFT,
        bold=True, indent=False, spacing_after=4,
    )
    table = doc.add_table(rows=1 + len(rows), cols=len(header))
    table.style = "Table Grid"
    # Заголовок
    for i, name in enumerate(header):
        cell = table.rows[0].cells[i]
        cell.text = ""
        para = cell.paragraphs[0]
        para.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = para.add_run(name)
        run.bold = True
        run.font.name = FONT_NAME
        run.font.size = Pt(12)
    # Тело
    for r_index, row in enumerate(rows, start=1):
        for c_index, value in enumerate(row):
            cell = table.rows[r_index].cells[c_index]
            cell.text = ""
            para = cell.paragraphs[0]
            para.alignment = WD_ALIGN_PARAGRAPH.LEFT
            pf = para.paragraph_format
            pf.line_spacing = 1.15
            run = para.add_run(str(value))
            run.font.name = FONT_NAME
            run.font.size = Pt(12)
    _styled_paragraph(doc, "", indent=False, spacing_after=6)


def page_break(doc: Document) -> None:
    doc.add_page_break()


# --------------------------------------------------------------------------- #
# Содержательные блоки
# --------------------------------------------------------------------------- #

def build_title_page(doc: Document) -> None:
    """Титульный лист — по эталону КНИТУ-КАИ."""
    for text in (
        "МИНИСТЕРСТВО НАУКИ И ВЫСШЕГО ОБРАЗОВАНИЯ",
        "РОССИЙСКОЙ ФЕДЕРАЦИИ",
        "федеральное государственное бюджетное образовательное",
        "учреждение высшего образования",
        "«Казанский национальный исследовательский технический",
        "университет им. А.Н. Туполева-КАИ»",
        "(КНИТУ-КАИ)",
    ):
        _styled_paragraph(
            doc, text, align=WD_ALIGN_PARAGRAPH.CENTER, indent=False,
        )
    _styled_paragraph(doc, "", indent=False)
    _styled_paragraph(
        doc, "Институт компьютерных технологий и защиты информации",
        align=WD_ALIGN_PARAGRAPH.CENTER, indent=False,
    )
    _styled_paragraph(
        doc, "(наименование института (факультета), филиала)",
        align=WD_ALIGN_PARAGRAPH.CENTER, indent=False, size=11,
    )
    _styled_paragraph(doc, "", indent=False)
    _styled_paragraph(
        doc, "Кафедра Прикладной Математики и Информатики",
        align=WD_ALIGN_PARAGRAPH.CENTER, indent=False,
    )
    _styled_paragraph(
        doc, "(наименование кафедры)",
        align=WD_ALIGN_PARAGRAPH.CENTER, indent=False, size=11,
    )
    _styled_paragraph(doc, "", indent=False)
    _styled_paragraph(
        doc, "09.03.04 «Программная инженерия»",
        align=WD_ALIGN_PARAGRAPH.CENTER, indent=False,
    )
    _styled_paragraph(
        doc, "(шифр и наименование направления подготовки (специальности))",
        align=WD_ALIGN_PARAGRAPH.CENTER, indent=False, size=11,
    )

    for _ in range(2):
        _styled_paragraph(doc, "", indent=False)
    _styled_paragraph(
        doc, "ПОЯСНИТЕЛЬНАЯ ЗАПИСКА",
        align=WD_ALIGN_PARAGRAPH.CENTER, bold=True, indent=False, size=16,
    )
    _styled_paragraph(
        doc, "К КУРСОВОЙ РАБОТЕ",
        align=WD_ALIGN_PARAGRAPH.CENTER, bold=True, indent=False, size=16,
    )
    _styled_paragraph(doc, "", indent=False)
    _styled_paragraph(
        doc, "по дисциплине:",
        align=WD_ALIGN_PARAGRAPH.CENTER, indent=False,
    )
    _styled_paragraph(
        doc, "«Технологии Веб-программирования»",
        align=WD_ALIGN_PARAGRAPH.CENTER, indent=False,
    )
    _styled_paragraph(doc, "", indent=False)
    _styled_paragraph(
        doc, "на тему: «Автоматизированная информационная система"
             " управления деятельностью салона-парикмахерской»",
        align=WD_ALIGN_PARAGRAPH.CENTER, indent=False,
    )
    for _ in range(3):
        _styled_paragraph(doc, "", indent=False)

    _styled_paragraph(
        doc,
        "Обучающийся                      4310                                                  ____________",
        align=WD_ALIGN_PARAGRAPH.LEFT, indent=False,
    )
    _styled_paragraph(
        doc,
        "                                               (номер группы)                     (подпись, дата)                         (Ф.И.О.)",
        align=WD_ALIGN_PARAGRAPH.LEFT, indent=False, size=10,
    )
    _styled_paragraph(doc, "", indent=False)
    _styled_paragraph(
        doc,
        "Руководитель                     доцент каф. ПМИ                           ____________",
        align=WD_ALIGN_PARAGRAPH.LEFT, indent=False,
    )
    _styled_paragraph(
        doc,
        "                                                                  (должность)                                                           (Ф.И.О.)",
        align=WD_ALIGN_PARAGRAPH.LEFT, indent=False, size=10,
    )
    for _ in range(2):
        _styled_paragraph(doc, "", indent=False)
    _styled_paragraph(
        doc, "Курсовая работа зачтена с оценкой __________________________________",
        align=WD_ALIGN_PARAGRAPH.LEFT, indent=False,
    )
    _styled_paragraph(doc, "", indent=False)
    _styled_paragraph(
        doc, "________________________",
        align=WD_ALIGN_PARAGRAPH.RIGHT, indent=False,
    )
    _styled_paragraph(
        doc, "(подпись, дата)",
        align=WD_ALIGN_PARAGRAPH.RIGHT, indent=False, size=10,
    )
    for _ in range(3):
        _styled_paragraph(doc, "", indent=False)
    _styled_paragraph(
        doc, "Казань 2026",
        align=WD_ALIGN_PARAGRAPH.CENTER, indent=False, bold=True,
    )
    page_break(doc)


def build_introduction(doc: Document) -> None:
    heading_centered(doc, "Введение")
    body(
        doc,
        "Современный салон-парикмахерская оказывает услуги десяткам клиентов "
        "ежедневно: каждая запись требует учёта свободного времени мастера, "
        "длительности услуги, истории посещений конкретного клиента и оплаты. "
        "При бумажном учёте администратор расходует значительную часть рабочего "
        "времени на ведение журналов и согласование расписаний между мастерами, "
        "а руководству салона приходится вручную сводить выручку и нагрузку "
        "мастеров за отчётный период.",
    )
    body(
        doc,
        "Темой курсовой работы является разработка и программная реализация "
        "клиент-серверного web-приложения «Автоматизированная информационная "
        "система управления деятельностью салона-парикмахерской». Система "
        "автоматизирует наиболее трудоёмкие операции: ведение справочников "
        "услуг и мастеров, формирование рабочего расписания, онлайн-запись "
        "клиентов с проверкой свободных временных слотов, ведение жизненного "
        "цикла записи (создана → подтверждена → выполняется → завершена/"
        "отменена/перенесена → архив), формирование отчётов о выручке и "
        "загрузке мастеров и долговременное архивирование записей за "
        "прошедший отчётный период.",
    )
    body(
        doc,
        "Приложение разработано в архитектуре «клиент — сервер»: серверная "
        "часть реализована на платформе Node.js c использованием фреймворка "
        "Express по паттерну MVC, представления построены на шаблонизаторе "
        "Pug с применением jQuery + AJAX на клиенте, а хранилище данных — "
        "реляционная СУБД MySQL 8. Реализация полностью соответствует "
        "проектной документации (Документы 1, 2, 3, 3+): варианты использования, "
        "диаграммы концептуальных и программных классов, диаграмма состояний "
        "записи."
    )
    page_break(doc)


def build_section_1(doc: Document) -> None:
    heading_centered(doc, "1. Постановка задачи")
    body(
        doc,
        "Целью курсовой работы является разработка и программная реализация "
        "клиент-серверного web-приложения, а также закрепление практических "
        "навыков проектирования информационных систем, освоенных при изучении "
        "дисциплины «Технологии Веб-программирования».",
    )
    body(doc, "В рамках курсовой работы решаются следующие задачи:")
    for item in (
        "анализ предметной области «салон-парикмахерская» и выделение "
        "категорий пользователей с их основными бизнес-процессами;",
        "проектирование архитектуры приложения, схемы базы данных и "
        "программных интерфейсов (REST API + страницы);",
        "проектирование жизненного цикла записи в виде конечного автомата "
        "с явно описанными разрешёнными переходами и ролевыми правами;",
        "программная реализация серверной и клиентской частей в стеке "
        "Node.js + Express + Pug + jQuery + MySQL;",
        "разработка функций администратора (управление пользователями, "
        "услугами, расписаниями, отчётами, архивами) и личных кабинетов "
        "мастера и клиента;",
        "реализация дополнительных функциональных возможностей: загрузка "
        "изображений услуг и фото мастеров, перенос/отмена записи мастером, "
        "смена статуса записи через выпадающее меню, сквозной поиск по "
        "всем справочникам, контроль числа активных администраторов и "
        "полный CRUD по каждой сущности;",
        "написание автоматических smoke-тестов на ключевые инварианты "
        "(state machine, валидаторы, форма ответов API).",
    ):
        bullet(doc, item)
    page_break(doc)


def build_section_2(doc: Document) -> None:
    heading_centered(doc, "2. Модель данных системы")
    body(
        doc,
        "Хранилище реализовано в виде реляционной БД MySQL 8 со схемой "
        "scripts/schema.sql. Модель состоит из шести предметных кластеров:",
    )
    for item in (
        "учётные записи и роли: roles, permissions, role_permissions, users;",
        "профили: clients, masters;",
        "каталог услуг: service_categories, services, master_services;",
        "расписание: schedules, time_slots;",
        "записи и аудит: appointments, appointment_time_slots, "
        "appointment_status_history;",
        "отчётность и архив: reports, report_items, archives, "
        "archived_appointments.",
    ):
        bullet(doc, item)
    body(
        doc,
        "Целостность данных обеспечивается внешними ключами (ON DELETE "
        "RESTRICT для бизнес-критичных связей, ON DELETE CASCADE для строк "
        "состава отчётов/архивов), уникальными индексами (например, "
        "(master_id, slot_start) для time_slots) и ENUM-полями для статусов "
        "записи и слотов. Слоты расписания материализуются при создании "
        "рабочего дня мастера, что упрощает контроль пересечений и поиск "
        "свободных интервалов."
    )
    page_break(doc)


def build_section_3(doc: Document) -> None:
    heading_centered(doc, "3. Стадия «Техническое задание»")
    # --- 3.1 ---
    subheading(doc, "3.1 Общая постановка задачи")
    body(
        doc,
        "Наименование разработки: автоматизированная информационная система "
        "управления деятельностью салона-парикмахерской (АИС «Салон»).",
    )
    body(
        doc,
        "Назначение системы: автоматизация процессов обслуживания клиентов, "
        "управления расписанием мастеров, учёта оказываемых услуг и "
        "формирования отчётной документации.",
    )
    body(
        doc,
        "Область применения: организация работы салона-парикмахерской "
        "(салона красоты), предоставляющего услуги стрижки, укладки, "
        "окрашивания и иные парикмахерские услуги с предварительной "
        "записью клиентов.",
    )
    body(
        doc,
        "Масштаб развёртывания: web-приложение, развёртываемое в локальной "
        "сети салона (рабочие места администратора и мастеров) с "
        "возможностью последующего расширения до общедоступного web-доступа "
        "для клиентов.",
    )

    # --- 3.2 ---
    subheading(doc, "3.2 Разработка терминологического словаря предметной области")
    add_table(
        doc,
        header=["Термин", "Определение"],
        rows=[
            ["Salon_System",
             "АИС «Салон-парикмахерская» в целом (web-приложение, БД, REST API)."],
            ["Web_Client",
             "Браузерный клиент (Pug-страницы + jQuery), выполняющий AJAX-запросы к REST API."],
            ["Auth_Service",
             "Подсистема аутентификации/авторизации: регистрация, вход, выход, проверка сессии, разграничение прав."],
            ["User_Manager",
             "Модуль управления учётными записями и ролями."],
            ["Catalog_Manager",
             "Модуль ведения справочников: услуги, категории, мастера."],
            ["Appointment_Manager",
             "Модуль управления записями: создание, перенос, отмена, проверка доступности, переходы состояний."],
            ["Service_Session_Manager",
             "Модуль обслуживания клиентов: открытие сеанса, ввод фактической стоимости, закрытие сеанса."],
            ["Reporting_Manager",
             "Модуль формирования отчётов и ведения архивов."],
            ["Role",
             "Роль пользователя — одна из admin, master, client, guest."],
            ["Appointment_Status",
             "Статус записи: Created, Confirmed, InService, Completed, Cancelled, Rescheduled, Archived."],
            ["Schedule",
             "Рабочее расписание мастера на дату (смена, рабочие часы)."],
            ["Time_Slot",
             "Дискретный временной интервал в расписании мастера (дата, время начала, длительность, статус free/busy)."],
            ["Visit_History",
             "История посещений клиента — выборка записей со статусом Completed."],
            ["Report",
             "Аналитический отчёт за период (выручка, нагрузка мастеров, история клиента)."],
            ["Archive",
             "Архив записей за прошедший отчётный период."],
        ],
        caption="Таблица 3.1 — Терминологический словарь",
    )

    # --- 3.3 ---
    subheading(doc, "3.3 Общие требования к проектируемой системе")
    body(doc, "Архитектурные и эксплуатационные требования:")
    for item in (
        "архитектура — клиент-серверная (HTTP, web-сервер + БД);",
        "хранилище данных — централизованная реляционная база данных MySQL 8 "
        "с кодировкой utf8mb4_unicode_ci;",
        "доступ к функционалу — через web-интерфейс (тонкий клиент в "
        "браузере);",
        "требования безопасности: регистрация и аутентификация пользователей; "
        "разграничение прав доступа (клиент / мастер / администратор); "
        "защита персональных данных клиентов; хранение паролей в виде "
        "bcrypt-хэшей; cookie-сессии с флагом HttpOnly.",
    ):
        bullet(doc, item)
    body(doc, "Функциональные требования:")
    for item in (
        "поддержка справочников системы (услуги, категории, мастера, клиенты);",
        "управление расписанием мастеров: создание смены, материализация "
        "временных слотов, удаление неиспользуемых расписаний;",
        "регистрация и аутентификация пользователей всех ролей;",
        "запись клиента на услугу к выбранному мастеру в указанный временной "
        "слот; перенос и отмена записи владельцем, мастером или администратором;",
        "ведение жизненного цикла записи в виде конечного автомата с явной "
        "матрицей разрешённых переходов и ролевых прав;",
        "поддержка мультимедиа: загрузка/удаление изображений услуг и фото "
        "мастеров администратором (JPEG/PNG/WebP, до 5 МБ);",
        "сквозной поиск (substring, case-insensitive) по основным сущностям "
        "в интерфейсе администратора и в личном кабинете мастера;",
        "смена статуса записи через выпадающее меню в интерфейсе с "
        "контролем разрешённых переходов и ролей;",
        "блокировка деактивации/удаления/смены роли последнего активного "
        "администратора;",
        "формирование отчётов (выручка, загрузка мастеров, история клиента) "
        "с возможностью экспорта в CSV;",
        "архивирование завершённых и отменённых записей за отчётный период.",
    ):
        bullet(doc, item)

    # --- 3.4 ---
    subheading(doc, "3.4 Категории пользователей проектируемой системы")
    add_table(
        doc,
        header=["Пользователь", "Основные бизнес-процессы"],
        rows=[
            ["Администратор салона",
             "Управление учётными записями (создание, активация, деактивация, смена роли). "
             "Ведение справочников: категории и услуги, мастера, клиенты, расписания. "
             "Полный CRUD по всем сущностям. Запись клиента и управление любыми записями "
             "(перенос, отмена, смена статуса). Загрузка изображений услуг и фото мастеров. "
             "Формирование отчётов и архивов. Сквозной поиск по всем справочникам."],
            ["Мастер (парикмахер)",
             "Просмотр личного расписания и активных записей. Перенос и отмена записи "
             "клиента в пределах своего расписания. Смена статуса записи через выпадающее "
             "меню (Confirmed → InService → Completed, а также корректировка ошибочно "
             "проставленного статуса). Ввод фактической стоимости при завершении услуги. "
             "Поиск по списку своих активных записей."],
            ["Клиент",
             "Регистрация и аутентификация. Просмотр каталога услуг и профилей мастеров. "
             "Запись на услугу к выбранному мастеру в свободный слот. Перенос и отмена "
             "собственной записи в статусах Created/Confirmed/Rescheduled. Просмотр истории "
             "посещений и собственного профиля."],
            ["Гость (неаутентифицированный посетитель)",
             "Просмотр главной страницы, каталога услуг и публичных профилей мастеров. "
             "Регистрация. Все операции, требующие аутентификации, скрыты для гостей."],
        ],
        caption="Таблица 3.2 — Пользователи и бизнес-процессы предметной области",
    )
    page_break(doc)


def build_section_4(doc: Document) -> None:
    heading_centered(doc, "4. Стадия «Эскизный проект»")
    # --- 4.1 ---
    subheading(doc, "4.1 Разработка программной архитектуры системы")
    body(
        doc,
        "Система реализована как монолитное web-приложение по паттерну MVC. "
        "Серверная часть (Node.js + Express) отдаёт два типа ответов: "
        "HTML-страницы серверного рендеринга (шаблонизатор Pug) и JSON "
        "(REST API под префиксом /api). Клиентская часть построена на "
        "jQuery с использованием AJAX — преимущественно в многошаговом "
        "мастере записи и в личных кабинетах. Хранилище — MySQL 8, "
        "доступ через драйвер mysql2/promise. Сессии хранятся в памяти "
        "сервера (express-session, cookie HttpOnly).",
    )
    body(doc, "Программная архитектура разбита на следующие подсистемы:")
    for item in (
        "подсистема аутентификации и авторизации — middleware/auth.js, "
        "controllers/authController.js;",
        "подсистема управления пользователями и профилями — models/User.js, "
        "Client.js, Master.js, controllers/adminController.js;",
        "подсистема каталога — models/ServiceCategory.js, Service.js, "
        "controllers/serviceController.js, masterController.js;",
        "подсистема расписания — models/Schedule.js, TimeSlot.js;",
        "подсистема записи и сеанса — models/Appointment.js, "
        "controllers/appointmentController.js;",
        "подсистема отчётности и архива — models/Report.js, Archive.js;",
        "подсистема мультимедиа — middleware/upload.js (multer), "
        "controllers/mediaController.js;",
        "сервис поиска — services/Search_Service.js (buildIlikeFilter, "
        "validateQuery).",
    ):
        bullet(doc, item)

    # --- 4.2 ---
    subheading(doc, "4.2 Диаграммы вариантов использования компонентов")
    body(
        doc,
        "На стадии эскизного проекта выделены три актора (Администратор, "
        "Мастер, Клиент) и гость, у каждого из которых имеется собственный "
        "набор сценариев. Полный перечень вариантов использования вместе "
        "с соответствующими маршрутами REST API и страницами Pug "
        "представлен в таблице 4.1."
    )
    add_table(
        doc,
        header=["Актор", "Вариант использования", "Реализация"],
        rows=[
            ["Гость", "Просмотр каталога услуг",
             "GET /services, GET /api/services"],
            ["Гость", "Регистрация",
             "GET /auth/register, POST /api/auth/register"],
            ["Клиент", "Аутентификация",
             "POST /api/auth/login"],
            ["Клиент", "Запись на услугу",
             "GET /appointments/new (wizard), POST /api/appointments"],
            ["Клиент", "Перенос своей записи",
             "POST /api/appointments/:id/reschedule"],
            ["Клиент", "Отмена своей записи",
             "POST /api/appointments/:id/cancel"],
            ["Мастер", "Просмотр личного расписания",
             "GET /account/master"],
            ["Мастер", "Подтверждение/выполнение услуги",
             "POST /api/appointments/:id/status (Confirmed → InService → Completed)"],
            ["Мастер", "Перенос/отмена записи клиента",
             "POST /api/appointments/:id/reschedule, /cancel"],
            ["Мастер", "Поиск по своим записям",
             "GET /account/master?q=..."],
            ["Администратор", "Управление пользователями (CRUD)",
             "/admin/users + POST/PUT/DELETE /api/admin/users[/:id]"],
            ["Администратор", "Управление справочниками услуг и мастеров",
             "/admin/services, /admin/masters, /admin/categories"],
            ["Администратор", "Управление расписанием",
             "POST /api/admin/masters/:id/schedule, DELETE /api/admin/schedule/:id"],
            ["Администратор", "Управление записями (CRUD, статус)",
             "/admin/appointments + /api/admin/appointments, /api/appointments/:id/status"],
            ["Администратор", "Мультимедиа",
             "POST/DELETE /api/admin/services/:id/image, /api/admin/masters/:id/image"],
            ["Администратор", "Отчёты и архивы",
             "/admin/reports, /api/admin/reports, /api/admin/archives"],
        ],
        caption="Таблица 4.1 — Сценарии вариантов использования",
    )

    # --- 4.3 ---
    subheading(doc, "4.3 Сценарии вариантов использования")
    body(
        doc,
        "Базовый сценарий записи клиента состоит из четырёх шагов:",
    )
    for item in (
        "1) выбор услуги из каталога;",
        "2) выбор мастера, предоставляющего услугу;",
        "3) выбор даты и свободного временного слота (загружается через "
        "GET /api/masters/:id/slots);",
        "4) подтверждение записи — POST /api/appointments. Слоты "
        "блокируются под SELECT ... FOR UPDATE, поэтому одновременные "
        "запросы на одни и те же слоты не приведут к двойной брони.",
    ):
        bullet(doc, item)
    body(
        doc,
        "Базовый сценарий обслуживания клиента (мастер): подтверждение "
        "записи (Created → Confirmed), запуск услуги (Confirmed → "
        "InService), ввод фактической стоимости и завершение услуги "
        "(InService → Completed). Все переходы фиксируются в таблице "
        "appointment_status_history с указанием инициатора, "
        "комментария и временной метки — это источник аудита и "
        "база для формирования отчётов."
    )
    page_break(doc)


def build_section_5(doc: Document) -> None:
    heading_centered(doc, "5. Стадия «Технический проект»")
    # --- 5.1 ---
    subheading(doc, "5.1 Разработка диаграмм концептуальных классов")
    body(
        doc,
        "Концептуальная модель отражена в таблице 5.1 — перечне основных "
        "сущностей предметной области и связей между ними.",
    )
    add_table(
        doc,
        header=["Сущность", "Атрибуты (ключевые)", "Связи"],
        rows=[
            ["User", "id, login, password_hash, role_id, full_name, email, phone, is_active",
             "1..1 — Client / Master (расширения профиля), 1..* — Appointment (как clientId/masterId)"],
            ["Client", "user_id (PK = users.id), birth_date, notes",
             "1..1 — User, 1..* — Appointment, 1..* — Report (как client_id)"],
            ["Master", "user_id (PK = users.id), specialization, bio, photo_url",
             "1..1 — User, *..* — Service (через master_services), 1..* — Schedule, Appointment"],
            ["ServiceCategory", "id, name, sort_order, is_active",
             "1..* — Service"],
            ["Service", "id, category_id, name, duration_min, base_price, image_url, is_active",
             "*..1 — ServiceCategory, *..* — Master, 1..* — Appointment"],
            ["Schedule", "id, master_id, date, shift_start, shift_end, slot_min",
             "*..1 — Master, 1..* — TimeSlot"],
            ["TimeSlot", "id, master_id, schedule_id, slot_start, duration_min, status",
             "*..1 — Master, *..1 — Schedule, 1..* — Appointment (через appointment_time_slots)"],
            ["Appointment",
             "id, client_id, master_id, service_id, start_at, end_at, status, base_price, actual_price",
             "*..1 — Client, *..1 — Master, *..1 — Service, *..* — TimeSlot, 1..* — AppointmentStatusHistory"],
            ["Report", "id, type, date_from, date_to, client_id, created_by, created_at",
             "1..* — ReportItem"],
            ["Archive", "id, period_from, period_to, created_by, created_at",
             "1..* — ArchivedAppointment"],
        ],
        caption="Таблица 5.1 — Концептуальные классы предметной области",
    )

    # --- 5.2 ---
    subheading(doc, "5.2 Разработка диаграмм программных классов")
    body(
        doc,
        "На стадии технического проекта программная структура реализована в "
        "виде девяти моделей в каталоге src/models/, восьми контроллеров в "
        "src/controllers/, middleware src/middleware/{auth,upload}.js, "
        "сервиса src/services/Search_Service.js и шаблонов Pug в "
        "src/views/. Соответствие подсистем Документа 2 программным "
        "компонентам отражено в таблице 5.2.",
    )
    add_table(
        doc,
        header=["Подсистема (Документ 2)", "Программные компоненты"],
        rows=[
            ["Администрирование",
             "adminController.js, models/User.js, Service.js, "
             "ServiceCategory.js, Master.js, Schedule.js"],
            ["Аутентификация и сессии",
             "authController.js, middleware/auth.js (requireAuth, requireRole), "
             "express-session"],
            ["Каталог и публичные страницы",
             "serviceController.js, masterController.js, homeController.js, "
             "views/services/*, views/masters/*"],
            ["Запись и сеанс обслуживания",
             "appointmentController.js, accountController.js, "
             "models/Appointment.js, TimeSlot.js"],
            ["Отчётность и архив",
             "models/Report.js, Archive.js, ветка adminController (apiBuildReport, "
             "apiExportReport, apiCreateArchive)"],
            ["Мультимедиа",
             "middleware/upload.js (multer + uuid), "
             "controllers/mediaController.js"],
            ["Поиск",
             "services/Search_Service.js (buildIlikeFilter, validateQuery), "
             "вызовы из всех list-методов моделей"],
        ],
        caption="Таблица 5.2 — Программные классы и их роль",
    )

    # --- 5.3 ---
    subheading(doc, "5.3 Разработка диаграмм состояний")
    body(
        doc,
        "Жизненный цикл записи описан конечным автоматом и реализован "
        "в src/models/Appointment.js: константа ALLOWED_TRANSITIONS "
        "перечисляет разрешённые переходы между статусами, а функция "
        "assertRoleCanTransition контролирует, кто может инициировать "
        "переход (клиент, мастер или администратор). Прямые переходы "
        "соответствуют рис. 9 Документа 3+; дополнительно для "
        "администратора и мастера разрешены откатные переходы — "
        "InService → Confirmed, Completed → InService, Cancelled → "
        "Created — необходимые для корректной работы выпадающего меню "
        "смены статуса (см. раздел 6 настоящей записки).",
    )
    add_table(
        doc,
        header=["Из статуса", "Допустимые переходы", "Инициатор"],
        rows=[
            ["Created", "Confirmed, Cancelled, Rescheduled",
             "клиент (Cancelled), мастер, администратор"],
            ["Confirmed", "InService, Cancelled, Rescheduled, Created (rollback)",
             "клиент (Cancelled, Rescheduled), мастер, администратор"],
            ["InService", "Completed, Cancelled, Confirmed (rollback)",
             "мастер, администратор"],
            ["Rescheduled", "Confirmed, Cancelled, Created (rollback)",
             "клиент, мастер, администратор"],
            ["Completed", "Archived, InService (rollback)",
             "администратор (Archived); rollback — только администратор"],
            ["Cancelled", "Archived, Created (rollback)",
             "администратор (Archived); rollback — только администратор"],
            ["Archived", "—",
             "терминальное состояние"],
        ],
        caption="Таблица 5.3 — Матрица переходов состояний записи",
    )
    body(
        doc,
        "Каждый успешный переход записывается в таблицу "
        "appointment_status_history (поля: appointment_id, from_status, "
        "to_status, changed_by, comment, created_at) — это источник "
        "аудита и часть требований к ведению истории посещений.",
    )
    page_break(doc)


def build_section_6_enhancements(doc: Document) -> None:
    heading_centered(doc, "6. Обзор результатов программного проекта")
    body(
        doc,
        "По итогам реализации система удовлетворяет проектным "
        "требованиям, перечисленным в .kiro/specs/salon-management-system/"
        "requirements.md, а также набору доработок, отдельно поставленных "
        "в техническом задании. Состояние каждой доработки и место "
        "реализации указано в таблице 6.1.",
    )
    add_table(
        doc,
        header=["Доработка", "Реализация", "Статус"],
        rows=[
            ["Поддержка мультимедиа (изображения услуг и фото мастеров)",
             "middleware/upload.js (multer, JPEG/PNG/WebP, лимит 5 МБ, UUID-имена); "
             "controllers/mediaController.js; маршруты POST/DELETE "
             "/api/admin/services/:id/image и /api/admin/masters/:id/image; "
             "статика отдаётся из public/uploads/{services,masters}.",
             "Реализовано"],
            ["Перенос/отмена записи мастером",
             "controllers/appointmentController.js (apiReschedule, apiCancel); "
             "ролевое разграничение через assertRoleCanTransition в "
             "models/Appointment.js; интерфейс — статусный dropdown и кнопки "
             "в views/account/master.pug.",
             "Реализовано"],
            ["Смена статуса записи через выпадающее меню",
             "Mixin views/partials/statusDropdown.pug используется в "
             "admin/appointments.pug, account/master.pug и account/client.pug; "
             "обработчик POST /api/appointments/:id/status через "
             "Appointment.setStatusForce; разрешённые переходы — таблица 5.3.",
             "Реализовано"],
            ["Сквозной поиск по сущностям",
             "services/Search_Service.js (buildIlikeFilter, validateQuery, "
             "экранирование %, _, \\, MySQL collation utf8mb4_unicode_ci); "
             "параметр q поддержан в list-методах моделей User, Client, Master, "
             "ServiceCategory, Service, Schedule, Appointment; поиск встроен в "
             "URL всех админ-страниц и в кабинет мастера.",
             "Реализовано"],
            ["Запрет деактивации/удаления последнего администратора",
             "models/User.js: isLastActiveAdmin → деактивация/удаление/"
             "снятие роли последнего активного admin отклоняется с "
             "ConflictError (code='last_active_admin'); проверка "
             "продублирована в adminController.assertNotLastActiveAdmin.",
             "Реализовано"],
            ["Полный CRUD по всем сущностям",
             "models/{User,Client,Master,ServiceCategory,Service,Schedule,"
             "Appointment}.js; маршруты в routes/api.js (GET/POST/PUT/DELETE "
             "для каждой сущности); страницы в views/admin/* с кнопками "
             "«Создать», «Редактировать», «Удалить» (модальное подтверждение).",
             "Реализовано"],
            ["Полнота функций администратора (ТЗ Документ 1)",
             "Все 8 сценариев Документа 2 (регистрация, аутентификация, каталог, "
             "запись, перенос, отмена, смена статуса, отчёты) реализованы и "
             "покрыты маршрутами; административные функции — пользователи, "
             "справочники, расписания, записи, отчёты (revenue/master_load/"
             "client_history с экспортом в CSV), архивы.",
             "Реализовано"],
        ],
        caption="Таблица 6.1 — Состояние доработок и место их реализации",
    )
    body(
        doc,
        "Корректность ключевых инвариантов подтверждается smoke-тестами "
        "(tests/smoke/*): загрузка всех модулей без циклических "
        "зависимостей, корректность матрицы ALLOWED_TRANSITIONS "
        "(включая откатные переходы для администратора), сериализация "
        "отчётов в CSV, единый формат ошибок API и валидаторы входа.",
    )
    page_break(doc)


def build_section_7_layouts(doc: Document) -> None:
    heading_centered(doc, "7. Макеты HTML-страниц системы")
    body(
        doc,
        "Все страницы построены на едином шаблоне layout.pug. Перечень "
        "ключевых страниц и их назначение приведён в таблице 7.1.",
    )
    add_table(
        doc,
        header=["Страница", "Шаблон", "Назначение"],
        rows=[
            ["Главная", "views/home.pug", "Главная страница с описанием салона и ссылками на каталог."],
            ["Вход / Регистрация", "views/auth/login.pug, register.pug",
             "Формы аутентификации/регистрации с серверной валидацией."],
            ["Каталог услуг", "views/services/list.pug, detail.pug",
             "Перечень услуг с фильтром по категории и переходом к деталям."],
            ["Перечень мастеров", "views/masters/list.pug, detail.pug",
             "Карточки мастеров с фото, специализацией и списком услуг."],
            ["Мастер записи", "views/appointments/book.pug",
             "Четырёхшаговый wizard: услуга → мастер → дата/слот → подтверждение."],
            ["Кабинет клиента", "views/account/client.pug",
             "Активные записи и история, действия «Отменить», «Перенести», смена статуса."],
            ["Кабинет мастера", "views/account/master.pug",
             "Активные записи по датам и история; поиск по клиенту/услуге/дате; смена статуса."],
            ["Админ-панель", "views/admin/dashboard.pug",
             "Сводная статистика по сущностям, быстрые ссылки."],
            ["Админ — пользователи", "views/admin/users.pug",
             "Создание/деактивация/смена роли, поиск, защита последнего админа."],
            ["Админ — справочники", "views/admin/{categories,services,masters,clients}.pug",
             "Полный CRUD, поиск по сущности, загрузка изображений (services, masters)."],
            ["Админ — расписания и записи", "views/admin/{schedules,appointments}.pug",
             "Создание расписаний, материализация слотов, поиск и смена статуса записи."],
            ["Админ — отчёты", "views/admin/reports.pug",
             "Формирование отчётов revenue/master_load/client_history, экспорт CSV."],
            ["Ошибки", "views/errors/{403,404,500}.pug",
             "Страницы доступа, не найдено и серверной ошибки."],
        ],
        caption="Таблица 7.1 — Макеты HTML-страниц системы",
    )
    page_break(doc)


def build_section_8_mvc(doc: Document) -> None:
    heading_centered(doc, "8. Структурная схема модулей ПО, составляющих систему")
    body(
        doc,
        "Приложение реализовано по паттерну MVC. Источник истины — "
        "src/app.js, который инициализирует Express, подключает "
        "middleware (express.json, express-session, статика), монтирует "
        "маршруты страниц (src/routes/index.js) и маршруты REST API "
        "(src/routes/api.js), и регистрирует глобальный обработчик "
        "ошибок (единый JSON-формат для /api/* и Pug-страницы для "
        "остальных путей).",
    )
    body(doc, "Структурная схема приложения:")
    for item in (
        "Model — src/models/*.js (доменные сущности, валидация, SQL);",
        "View — src/views/**/*.pug (серверный рендеринг HTML), "
        "public/css/styles.css, public/js/app.js (клиентский jQuery + AJAX);",
        "Controller — src/controllers/*.js (валидация входа, оркестрация "
        "моделей, формирование JSON или рендеринг страницы);",
        "Routing — src/routes/{index.js, api.js} (маршрутизация HTTP);",
        "Middleware — src/middleware/{auth,upload}.js (контроль доступа, "
        "загрузка файлов);",
        "Services — src/services/Search_Service.js (поисковый "
        "фильтр-генератор);",
        "Infrastructure — src/config/{index.js, db.js} (чтение .env, "
        "mysql2 pool, withTransaction).",
    ):
        bullet(doc, item)
    page_break(doc)


def build_section_9_classes(doc: Document) -> None:
    heading_centered(doc, "9. Диаграмма классов разработанной системы")
    body(
        doc,
        "Программные модели и контроллеры образуют пять кластеров. "
        "Состав классов и их публичный API представлен в таблице 9.1.",
    )
    add_table(
        doc,
        header=["Класс / модуль", "Публичные методы / экспорт"],
        rows=[
            ["User",
             "findById, findByLogin, create, list, update, deactivate, remove, "
             "activate, setRole, isLastActiveAdmin, publicView"],
            ["Client",
             "create, findByUserId, list, updateProfile"],
            ["Master",
             "create, findById, list, updateProfile, setActive, "
             "listServices, attachService, detachService"],
            ["ServiceCategory",
             "list, findById, create, update, remove"],
            ["Service",
             "list, findById, create, update, remove, deactivate, "
             "setImage, deleteImage"],
            ["Schedule",
             "create, listByMaster, listAll, findById, remove"],
            ["TimeSlot",
             "listFreeForMaster, setStatus (free/busy)"],
            ["Appointment",
             "ALLOWED_TRANSITIONS, create, listAll, listForClient, "
             "listForMaster, cancel, reschedule, setStatus, setStatusForce, "
             "complete, archive"],
            ["Report",
             "buildRevenue, buildMasterLoad, buildClientHistory, persist, "
             "findById, exportCsv"],
            ["Archive",
             "create, list, findById"],
            ["authController",
             "showLogin, showRegister, login, register, logout, me"],
            ["adminController",
             "dashboard, *Page (users/clients/masters/categories/schedules/"
             "appointments/services/reports), *List/*Create/*Update/*Delete "
             "API для каждой сущности, apiBuildReport/apiGetReport/"
             "apiExportReport, apiCreateArchive"],
            ["appointmentController",
             "bookingPage, apiCreate, apiMine, apiCancel, apiReschedule, "
             "apiSetStatus"],
            ["accountController",
             "clientDashboard, masterDashboard (с поиском q)"],
            ["mediaController",
             "uploadServiceImage, deleteServiceImage, uploadMasterPhoto, "
             "deleteMasterPhoto, normalizeMulterError"],
            ["Search_Service",
             "buildIlikeFilter, validateQuery"],
            ["middleware/auth",
             "requireAuth, requireRole"],
            ["middleware/upload",
             "uploadServiceImage, uploadMasterPhoto, makeUpload"],
        ],
        caption="Таблица 9.1 — Программные классы и их публичный API",
    )
    page_break(doc)


def build_section_10_stack(doc: Document) -> None:
    heading_centered(doc, "10. Обзор ПО, выбранного для реализации системы")

    subheading(doc, "10.1 Среда разработки — Visual Studio Code")
    body(
        doc,
        "Visual Studio Code — кроссплатформенный редактор кода с богатой "
        "экосистемой расширений (ESLint, GitLens, Pug/Jade language "
        "support). Используется как основной редактор для разработки "
        "проекта.",
    )

    subheading(doc, "10.2 Веб-браузер и инструменты разработчика")
    body(
        doc,
        "Тестирование клиентской части выполнено в современных браузерах "
        "на базе Chromium с использованием Developer Tools для отладки "
        "AJAX-запросов и инспекции DOM.",
    )

    subheading(doc, "10.3 Программная платформа Node.js")
    body(
        doc,
        "Node.js 18+ — серверная среда выполнения JavaScript на основе "
        "движка V8. Используется для запуска Express-приложения; "
        "package.json фиксирует версию через поле engines.",
    )

    subheading(doc, "10.4 Фреймворк Express")
    body(
        doc,
        "Express ^4.21 — минималистичный web-фреймворк для Node.js, "
        "обеспечивающий маршрутизацию HTTP, цепочки middleware, "
        "обработку запросов/ответов, шаблонизаторы и единый "
        "обработчик ошибок.",
    )

    subheading(doc, "10.5 Шаблонизатор Pug")
    body(
        doc,
        "Pug ^3.0 — компактный высокоуровневый шаблонизатор с "
        "индентируемым синтаксисом, миксинами (используются для "
        "statusDropdown и confirmDeleteModal) и поддержкой "
        "наследования (layout.pug).",
    )

    subheading(doc, "10.6 СУБД MySQL")
    body(
        doc,
        "MySQL 8 — реляционная СУБД с поддержкой ENUM, оконных функций "
        "и кодировки utf8mb4_unicode_ci. Соединения — через драйвер "
        "mysql2/promise (пул соединений, prepared statements, "
        "FOR UPDATE-блокировки в транзакции бронирования).",
    )

    subheading(doc, "10.7 Дополнительные библиотеки")
    body(
        doc,
        "bcryptjs — хэширование паролей (cost ≥ 10); express-session — "
        "серверные сессии в cookie; multer — загрузка файлов; uuid — "
        "генерация уникальных имён для загружаемых файлов; "
        "dotenv — чтение конфигурации из .env. Для тестов: Mocha + "
        "Chai + Supertest + fast-check.",
    )
    page_break(doc)


def build_section_11_manual(doc: Document) -> None:
    heading_centered(doc, "11. Руководство пользователя")

    subheading(doc, "11.1 Общий порядок запуска и входа в систему")
    body(
        doc,
        "Для запуска приложения необходимо: установить MySQL 8, создать "
        "БД salon (см. README.md, раздел 1); установить зависимости "
        "командой npm install; скопировать .env.example в .env; "
        "выполнить миграции (npm run db:migrate) и сидеры (npm run "
        "db:seed); запустить сервер (npm start). После запуска "
        "приложение доступно по адресу http://localhost:3000. "
        "Демо-учётные записи перечислены в README.md.",
    )

    subheading(doc, "11.2 Общая структура интерфейса")
    body(
        doc,
        "Шапка содержит ссылку на главную, каталог услуг, перечень "
        "мастеров и (для аутентифицированных пользователей) ссылку на "
        "соответствующий личный кабинет либо админ-панель. Кнопка "
        "«Выход» завершает сессию и возвращает пользователя на главную.",
    )

    subheading(doc, "11.3 Работа администратора")
    body(
        doc,
        "После входа администратор попадает на /admin — сводная "
        "статистика и быстрые переходы. Для каждой сущности (категории, "
        "услуги, мастера, клиенты, пользователи, расписания, записи) "
        "предусмотрены отдельные страницы со сквозным поиском (поле q "
        "вверху списка), кнопками создания, редактирования и удаления "
        "(модальное окно подтверждения).",
    )
    body(doc, "Особенности административных операций:")
    for item in (
        "загрузка изображения услуги/мастера: POST /api/admin/services/:id"
        "/image, /api/admin/masters/:id/image (поле image/photo, "
        "JPEG/PNG/WebP, до 5 МБ);",
        "смена статуса записи: выпадающее меню в столбце «Статус» "
        "таблицы /admin/appointments — выбор статуса инициирует "
        "POST /api/appointments/:id/status;",
        "блокировка деактивации/удаления/снятия роли последнего "
        "администратора: попытка приводит к ошибке "
        "last_active_admin, отображается всплывающим сообщением;",
        "формирование отчёта: на /admin/reports выбирается тип "
        "(revenue/master_load/client_history), период и (для client_history) "
        "клиент; готовый отчёт можно экспортировать в CSV;",
        "архивирование: POST /api/admin/archives с указанием периода "
        "переносит завершённые/отменённые записи в archived_appointments "
        "и проставляет статус Archived.",
    ):
        bullet(doc, item)

    subheading(doc, "11.4 Работа мастера")
    body(
        doc,
        "После входа мастер попадает на /account/master, где отображены "
        "активные записи (сгруппированные по датам) и история. Сквозной "
        "поиск (поле q) фильтрует список по клиенту, услуге, дате и "
        "статусу. Доступны действия:",
    )
    for item in (
        "подтверждение записи (Created → Confirmed) — кнопка/dropdown;",
        "запуск услуги (Confirmed → InService);",
        "завершение услуги (InService → Completed) с указанием "
        "фактической стоимости;",
        "перенос записи на новый слот (POST /api/appointments/:id/"
        "reschedule);",
        "отмена записи (POST /api/appointments/:id/cancel);",
        "корректировка ошибочно проставленного статуса через "
        "статус-dropdown (см. таблицу 5.3).",
    ):
        bullet(doc, item)

    subheading(doc, "11.5 Работа клиента")
    body(
        doc,
        "Клиент, прошедший аутентификацию, попадает на /account: "
        "активные записи и история посещений. Для записи на новую "
        "услугу клиент использует «+ Новая запись» — четырёхшаговый "
        "wizard /appointments/new. Доступные действия со своими "
        "записями в статусах Created/Confirmed/Rescheduled: отмена "
        "и перенос; смена статуса для клиента ограничена переходом "
        "в Cancelled.",
    )

    subheading(doc, "11.6 Разграничение доступа к страницам системы")
    body(
        doc,
        "Middleware requireAuth и requireRole в src/middleware/auth.js "
        "контролирует доступ к страницам и REST API. Для HTML-маршрутов "
        "при отсутствии прав возвращается страница 403; для /api/* — "
        "JSON { error: \"forbidden\" } со статусом 403. Аналогично "
        "обрабатываются 401 (нет сессии) и 404.",
    )
    page_break(doc)


def build_conclusion(doc: Document) -> None:
    heading_centered(doc, "Заключение")
    body(
        doc,
        "В ходе курсовой работы спроектирована и реализована "
        "автоматизированная информационная система управления "
        "деятельностью салона-парикмахерской. Реализация полностью "
        "соответствует проектной документации (Документы 1, 2, 3, 3+) "
        "и дополнительным требованиям технического задания.",
    )
    body(doc, "В рамках работы выполнены следующие задачи:")
    for item in (
        "проведён анализ предметной области, выделены роли пользователей "
        "(администратор, мастер, клиент, гость) и их бизнес-процессы;",
        "спроектирована модель данных (10 моделей в src/models/) и "
        "построена реляционная схема в MySQL 8;",
        "реализован REST API и серверный рендеринг страниц на Pug;",
        "реализован конечный автомат жизненного цикла записи с явной "
        "матрицей разрешённых переходов и ролевыми правами;",
        "реализованы все доработки технического задания: мультимедиа, "
        "перенос/отмена записи мастером, смена статуса через dropdown, "
        "сквозной поиск, блокировка деактивации последнего админа, "
        "полный CRUD по сущностям, полный набор административных "
        "функций;",
        "написаны smoke-тесты (Mocha + Chai + Supertest), покрывающие "
        "ключевые инварианты state machine, валидаторы, формат ошибок "
        "API и сериализацию отчётов в CSV.",
    ):
        bullet(doc, item)
    body(
        doc,
        "Программная реализация выполнена в стеке Node.js 18+ + Express + "
        "Pug + jQuery + MySQL 8 и пригодна для развёртывания в "
        "локальной сети салона. Дальнейшее развитие возможно в "
        "направлении интеграции с онлайн-оплатой, уведомлений по "
        "электронной почте/SMS и переноса серверных сессий в "
        "Redis для горизонтального масштабирования.",
    )
    page_break(doc)


def build_references(doc: Document) -> None:
    heading_centered(doc, "Список использованных источников")
    refs = [
        "Node.js — официальная документация. URL: https://nodejs.org/docs.",
        "Express — Web framework for Node.js. URL: https://expressjs.com.",
        "Pug — Robust, elegant template engine. URL: https://pugjs.org.",
        "MySQL 8.0 Reference Manual. URL: https://dev.mysql.com/doc.",
        "jQuery API Documentation. URL: https://api.jquery.com.",
        "multer — middleware for handling multipart/form-data. URL: "
        "https://github.com/expressjs/multer.",
        "Mocha — JavaScript test framework. URL: https://mochajs.org.",
        "Chai — BDD/TDD assertion library. URL: https://www.chaijs.com.",
        "Supertest — HTTP assertions made easy. URL: "
        "https://github.com/ladjs/supertest.",
        "Bcryptjs — Optimized bcrypt in plain JavaScript. URL: "
        "https://github.com/dcodeIO/bcrypt.js.",
        "Salon-app — исходный код проекта. URL: "
        "https://github.com/overd4rk14/Salon-app.",
    ]
    for i, r in enumerate(refs, start=1):
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
        pf = p.paragraph_format
        pf.line_spacing = LINE_SPACING
        pf.first_line_indent = Cm(0)
        pf.left_indent = Cm(0.6)
        run = p.add_run(f"{i}. {r}")
        run.font.name = FONT_NAME
        run.font.size = FONT_SIZE


# --------------------------------------------------------------------------- #
# Точка входа
# --------------------------------------------------------------------------- #

def build(output: Path) -> None:
    doc = Document()
    _set_default_font(doc)

    # Поля A4 ~2.5 / 2.5 / 2.5 / 1.5 — приблизительно как в эталоне.
    for section in doc.sections:
        section.left_margin = Cm(3.0)
        section.right_margin = Cm(1.5)
        section.top_margin = Cm(2.0)
        section.bottom_margin = Cm(2.0)

    build_title_page(doc)
    build_introduction(doc)
    build_section_1(doc)
    build_section_2(doc)
    build_section_3(doc)
    build_section_4(doc)
    build_section_5(doc)
    build_section_6_enhancements(doc)
    build_section_7_layouts(doc)
    build_section_8_mvc(doc)
    build_section_9_classes(doc)
    build_section_10_stack(doc)
    build_section_11_manual(doc)
    build_conclusion(doc)
    build_references(doc)

    output.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(output))
    print(f"OK: {output}")


def main(argv: list[str]) -> int:
    if len(argv) > 2:
        print("usage: build_explanatory_note.py [output_path]", file=sys.stderr)
        return 2
    target = Path(argv[1]) if len(argv) == 2 else Path("docs/explanatory_note.docx")
    build(target)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
