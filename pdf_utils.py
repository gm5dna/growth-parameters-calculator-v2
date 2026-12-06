"""PDF report generation using ReportLab."""
import base64
import logging
import os
from datetime import datetime as dt
from io import BytesIO

from PIL import Image as PILImage
from PIL import UnidentifiedImageError
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import cm
from reportlab.pdfgen.canvas import Canvas as BaseCanvas
from reportlab.platypus import (
    Image,
    KeepTogether,
    PageBreak,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

logger = logging.getLogger(__name__)

# Per-image caps for chart uploads. Defaults can be overridden via env so
# ops can tighten them without redeploying code.
MAX_CHART_IMAGE_BYTES = int(os.environ.get("MAX_CHART_IMAGE_BYTES", 2 * 1024 * 1024))  # 2 MB
MAX_CHART_IMAGE_DIM = int(os.environ.get("MAX_CHART_IMAGE_DIM", 4000))  # px
_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
_PNG_DATA_URL_PREFIX = "data:image/png;base64,"

# Align PIL's own decompression-bomb guard with our per-image dimension cap so
# a malicious PNG declaring huge IHDR dimensions is rejected before any pixel
# data is decoded. PIL raises DecompressionBombError once this is exceeded.
PILImage.MAX_IMAGE_PIXELS = MAX_CHART_IMAGE_DIM * MAX_CHART_IMAGE_DIM


def _decode_chart_image(data_url):
    """Validate a chart-image data URL and return a PIL Image ready to embed.

    Raises ValueError with a human-readable message when the payload fails
    any of the format/size/dimension checks. The caller surfaces the message
    as a structured warning.

    Dimensions are inspected immediately after ``Image.open()`` (which only
    parses the PNG IHDR chunk) so an attacker cannot smuggle an oversized
    image past validation by compressing it heavily enough to fit the byte
    cap — the dimension check runs before any pixel data is decompressed.
    """
    if not isinstance(data_url, str) or not data_url.startswith(_PNG_DATA_URL_PREFIX):
        raise ValueError("Only PNG data URLs are accepted.")
    encoded = data_url[len(_PNG_DATA_URL_PREFIX):]
    try:
        image_bytes = base64.b64decode(encoded, validate=True)
    except (ValueError, TypeError) as e:
        raise ValueError("Chart image is not valid base64.") from e
    if len(image_bytes) > MAX_CHART_IMAGE_BYTES:
        raise ValueError(
            f"Chart image exceeds the {MAX_CHART_IMAGE_BYTES // 1024} KB limit."
        )
    if not image_bytes.startswith(_PNG_SIGNATURE):
        raise ValueError("Chart image is not a valid PNG.")
    try:
        img = PILImage.open(BytesIO(image_bytes))
        # IHDR is parsed during open(); width/height are available here
        # WITHOUT touching IDAT, so reject before verify()/load().
        if img.width > MAX_CHART_IMAGE_DIM or img.height > MAX_CHART_IMAGE_DIM:
            raise ValueError(
                f"Chart image exceeds the {MAX_CHART_IMAGE_DIM} px dimension limit."
            )
        img.verify()
        # verify() closes the file pointer; re-open for usage.
        img = PILImage.open(BytesIO(image_bytes))
        img.load()
    except PILImage.DecompressionBombError as e:
        raise ValueError(
            f"Chart image exceeds the {MAX_CHART_IMAGE_DIM} px dimension limit."
        ) from e
    except (UnidentifiedImageError, OSError) as e:
        raise ValueError("Chart image could not be decoded.") from e
    if img.format != "PNG":
        raise ValueError("Chart image must be PNG.")
    return img, image_bytes

# Colour palette
BLUE_ACCENT = colors.HexColor("#096b78")
HEADER_BG = colors.HexColor("#e8f4f6")
GRID_LINE = colors.HexColor("#e5e7eb")


def _table_style(font_size, v_pad, h_pad):
    """Shared TableStyle commands for the measurements tables.

    font_size applies to header and data rows; v_pad/h_pad set top/bottom and
    left/right cell padding respectively.
    """
    return [
        ("BACKGROUND", (0, 0), (-1, 0), HEADER_BG),
        ("TEXTCOLOR", (0, 0), (-1, 0), BLUE_ACCENT),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, 0), font_size),
        ("FONTNAME", (0, 1), (-1, -1), "Helvetica"),
        ("FONTSIZE", (0, 1), (-1, -1), font_size),
        ("GRID", (0, 0), (-1, -1), 0.5, GRID_LINE),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#fafafa")]),
        ("ALIGN", (1, 0), (-1, -1), "CENTRE"),
        ("ALIGN", (0, 0), (0, -1), "LEFT"),
        ("TOPPADDING", (0, 0), (-1, -1), v_pad),
        ("BOTTOMPADDING", (0, 0), (-1, -1), v_pad),
        ("LEFTPADDING", (0, 0), (-1, -1), h_pad),
        ("RIGHTPADDING", (0, 0), (-1, -1), h_pad),
    ]


# Reference display names
REFERENCE_NAMES = {
    "uk-who": "UK-WHO",
    "turners-syndrome": "Turner Syndrome",
    "trisomy-21": "Trisomy 21",
    "cdc": "CDC (US)",
    "who": "WHO",
    "trisomy-21-aap": "Trisomy 21 (AAP, US)",
}

# Disclaimer text — kept consistent with the README and the in-app banner so
# every surface says the same thing: this tool is for educational and research
# use only, NOT for clinical decision-making without independent verification.
DISCLAIMER_TEXT = (
    "Disclaimer: This report is generated by an experimental tool for educational "
    "and research use only. It must NOT be used for clinical decision-making "
    "without independent verification. All growth parameters are derived from "
    "validated RCPCH reference data, but clinicians must exercise professional "
    "judgement and verify each value against the primary source. "
    "No patient-identifiable information is stored by this application."
)


class NumberedCanvas(BaseCanvas):
    """Canvas subclass that draws 'Page X of Y' footers using two-pass technique.

    First pass: showPage() saves each page's state instead of emitting it.
    Second pass: save() replays all pages, adds the footer, then emits them.
    """

    def __init__(self, *args, footer_text="", **kwargs):
        BaseCanvas.__init__(self, *args, **kwargs)
        self._saved_page_states = []
        self._footer_text = footer_text

    def showPage(self):
        self._saved_page_states.append(dict(self.__dict__))
        self._startPage()  # reset canvas state for next page without emitting

    def save(self):
        num_pages = len(self._saved_page_states)
        for state in self._saved_page_states:
            self.__dict__.update(state)
            self.setFont("Helvetica", 8)
            self.setFillColor(colors.grey)
            self.drawRightString(
                A4[0] - 2 * cm, 1.2 * cm, f"Page {self._pageNumber} of {num_pages}"
            )
            if self._footer_text:
                self.drawString(2 * cm, 1.2 * cm, self._footer_text)
            BaseCanvas.showPage(self)
        BaseCanvas.save(self)


class GrowthReportPDF:
    """Generates a PDF growth parameters report.

    Args:
        results: Calculation results dict from /calculate endpoint.
        patient_info: Dict with sex, birth_date, measurement_date, reference.
        chart_images: Optional dict mapping chart name to base64 data URL strings.
    """

    def __init__(self, results, patient_info, chart_images=None):
        self.results = results
        self.patient_info = patient_info
        self.chart_images = chart_images or {}
        self.rejected_images = []
        self._init_styles()

    def _init_styles(self):
        """Initialise paragraph styles."""
        self.styles = getSampleStyleSheet()

        self.styles.add(
            ParagraphStyle(
                "ReportTitle",
                parent=self.styles["Heading1"],
                fontName="Helvetica-Bold",
                fontSize=18,
                textColor=BLUE_ACCENT,
                spaceAfter=6,
            )
        )

        self.styles.add(
            ParagraphStyle(
                "SectionTitle",
                parent=self.styles["Heading2"],
                fontName="Helvetica-Bold",
                fontSize=12,
                textColor=BLUE_ACCENT,
                spaceBefore=12,
                spaceAfter=6,
            )
        )

        self.styles.add(
            ParagraphStyle(
                "BandNote",
                parent=self.styles["Normal"],
                fontName="Helvetica-Oblique",
                fontSize=8.5,
                textColor=colors.HexColor("#555555"),
                leading=10,
            )
        )
        self.styles.add(
            ParagraphStyle(
                "Disclaimer",
                parent=self.styles["Normal"],
                fontName="Helvetica",
                fontSize=8,
                textColor=colors.grey,
                spaceBefore=12,
            )
        )

        self.styles.add(
            ParagraphStyle(
                "WarningText",
                parent=self.styles["Normal"],
                fontName="Helvetica-Bold",
                fontSize=10,
                textColor=colors.HexColor("#92400e"),
                spaceBefore=2,
                spaceAfter=2,
            )
        )

        self.styles.add(
            ParagraphStyle(
                "BulletItem",
                parent=self.styles["Normal"],
                fontName="Helvetica",
                fontSize=10,
                leftIndent=12,
                spaceBefore=2,
                spaceAfter=2,
            )
        )

        self.styles.add(
            ParagraphStyle(
                "SubInfo",
                parent=self.styles["Normal"],
                fontName="Helvetica",
                fontSize=9,
                textColor=colors.HexColor("#5c6878"),
                spaceAfter=2,
            )
        )

    def generate(self):
        """Build the PDF and return a BytesIO buffer.

        Returns:
            BytesIO: Buffer containing the generated PDF, seeked to position 0.
        """
        buffer = BytesIO()
        doc = SimpleDocTemplate(
            buffer,
            pagesize=A4,
            leftMargin=2 * cm,
            rightMargin=2 * cm,
            topMargin=2 * cm,
            bottomMargin=2 * cm,
        )

        story = []
        self._add_header(story)
        self._add_patient_info(story)
        self._add_measurements_table(story)
        self._add_additional_parameters(story)
        self._add_warnings(story)
        self._add_chart_images(story)
        self._add_previous_measurements(story)
        self._add_disclaimer(story)

        footer_text = self._provenance_footer()

        def make_canvas(*args, **kwargs):
            return NumberedCanvas(*args, footer_text=footer_text, **kwargs)

        doc.build(story, canvasmaker=make_canvas)
        buffer.seek(0)
        return buffer

    def _provenance_footer(self):
        """Footer line naming the calculation engine and reference, if known."""
        prov = self.results.get("provenance")
        if not isinstance(prov, dict) or not prov.get("engine_version"):
            return ""
        ref_key = prov.get("growth_reference") or self.patient_info.get("reference", "uk-who")
        ref_name = REFERENCE_NAMES.get(ref_key, ref_key)
        return (
            f"Calculated with {prov.get('engine', 'rcpchgrowth')} "
            f"{prov['engine_version']} \u00b7 reference: {ref_name}"
        )

    def _add_header(self, story):
        """Add report title and generation metadata."""
        story.append(Paragraph("GROWTH PARAMETERS REPORT", self.styles["ReportTitle"]))

        now = dt.now().strftime("%d/%m/%Y %H:%M")
        ref_key = self.patient_info.get("reference", "uk-who")
        ref_name = REFERENCE_NAMES.get(ref_key, ref_key)
        story.append(
            Paragraph(
                f"Generated: {now} &nbsp;&nbsp;|&nbsp;&nbsp; Reference: {ref_name}",
                self.styles["SubInfo"],
            )
        )
        story.append(Spacer(1, 12))

    def _add_patient_info(self, story):
        """Add patient demographics section."""
        story.append(Paragraph("Patient Information", self.styles["SectionTitle"]))

        sex = self.patient_info.get("sex", "").capitalize()
        birth_date = self._format_date(self.patient_info.get("birth_date", ""))
        measurement_date = self._format_date(
            self.patient_info.get("measurement_date", "")
        )

        age_cal = self.results.get("age_calendar", {})
        age_str = self._format_calendar_age(age_cal)
        age_decimal = self.results.get("age_years", "")

        info_lines = [
            f"<b>Sex:</b> {sex}",
            f"<b>Date of birth:</b> {birth_date}",
            f"<b>Measurement date:</b> {measurement_date}",
            f"<b>Age:</b> {age_str} ({age_decimal:.2f} years)"
            if isinstance(age_decimal, (int, float))
            else f"<b>Age:</b> {age_str}",
        ]

        if self.results.get("gestation_correction_applied"):
            corrected_cal = self.results.get("corrected_age_calendar", {})
            corrected_dec = self.results.get("corrected_age_years", "")
            corrected_str = self._format_calendar_age(corrected_cal)
            if corrected_str:
                info_lines.append(
                    f"<b>Corrected age:</b> {corrected_str} ({corrected_dec:.2f} years)"
                    if isinstance(corrected_dec, (int, float))
                    else f"<b>Corrected age:</b> {corrected_str}"
                )

        for line in info_lines:
            story.append(Paragraph(line, self.styles["Normal"]))
        story.append(Spacer(1, 8))

    def _add_measurements_table(self, story):
        """Add table of current measurements with centile and SDS."""
        measurements = []
        for key, label, unit in [
            ("weight", "Weight", "kg"),
            ("height", "Height", "cm"),
            ("bmi", "BMI", "kg/m\u00b2"),
            ("ofc", "OFC", "cm"),
        ]:
            m = self.results.get(key)
            if m and isinstance(m, dict):
                value = m.get("value", "")
                centile = self._fmt_centile(m.get("centile"))
                sds = self._fmt_sds(m.get("sds"))
                measurements.append((label, f"{value} {unit}", centile, sds))
                band = m.get("centile_band")
                if band:
                    measurements.append((Paragraph(band, self.styles["BandNote"]), "", "", ""))

        if not measurements:
            return

        story.append(Paragraph("Current Measurements", self.styles["SectionTitle"]))

        header = ["Parameter", "Value", "Centile", "SDS"]
        data = [header] + list(measurements)

        col_widths = [4.5 * cm, 4.5 * cm, 4 * cm, 4 * cm]
        table = Table(data, colWidths=col_widths)
        # Band-sentence rows (a Paragraph in column 0) span the full width.
        band_spans = [
            ("SPAN", (0, i), (-1, i))
            for i, row in enumerate(data)
            if isinstance(row[0], Paragraph)
        ]
        table.setStyle(TableStyle(band_spans + _table_style(10, 6, 8)))
        story.append(table)
        story.append(Spacer(1, 8))

    def _add_additional_parameters(self, story):
        """Add bullet list of additional calculated parameters."""
        items = []

        # BSA
        bsa = self.results.get("bsa")
        if bsa and isinstance(bsa, dict):
            items.append(
                f"\u2022 <b>BSA:</b> {bsa['value']} m\u00b2 ({bsa['method']} method)"
            )

        # BMI percentage median
        bmi = self.results.get("bmi")
        if bmi and isinstance(bmi, dict) and bmi.get("percentage_median") is not None:
            items.append(
                f"\u2022 <b>BMI % of median:</b> {bmi['percentage_median']}%"
            )

        # Height velocity
        hv = self.results.get("height_velocity")
        if hv and isinstance(hv, dict) and hv.get("value") is not None:
            vel = self._fmt_value(hv["value"], 1)
            based_on = hv.get("based_on_date", "")
            suffix = f" (based on measurement from {self._format_date(based_on)})" if based_on else ""
            items.append(
                f"\u2022 <b>Height velocity:</b> {vel} cm/year{suffix}"
            )

        # Mid-parental height
        mph = self.results.get("mid_parental_height")
        if mph and isinstance(mph, dict):
            mph_val = self._fmt_value(mph.get("mid_parental_height"), 1)
            lower = self._fmt_value(mph.get("target_range_lower"), 1)
            upper = self._fmt_value(mph.get("target_range_upper"), 1)
            items.append(
                f"\u2022 <b>Mid-parental height:</b> {mph_val} cm "
                f"(target range {lower}\u2013{upper} cm)"
            )

        # Bone age
        ba = self.results.get("bone_age_height")
        if ba and isinstance(ba, dict):
            ba_val = self._fmt_value(ba.get("bone_age"), 1)
            ba_std_code = ba.get("standard", "gp")
            ba_std = "Greulich-Pyle" if ba_std_code == "gp" else "TW3"
            ba_centile = self._fmt_centile(ba.get("centile"))
            ba_sds = self._fmt_sds(ba.get("sds"))
            ba_when = ""
            if ba.get("assessment_date"):
                ba_when = f", assessed {self._format_date(ba['assessment_date'])}"
                if ba.get("within_window") is False:
                    ba_when += " (outside \u00b11 month window)"
            items.append(
                f"\u2022 <b>Bone age:</b> {ba_val} years ({ba_std}{ba_when}) \u2014 "
                f"height for bone age: centile {ba_centile}, SDS {ba_sds}"
            )

        # GH dose
        gh = self.results.get("gh_dose")
        if gh and isinstance(gh, dict):
            selected = gh.get("selected_daily_dose_mg")
            daily = gh.get("initial_daily_dose")
            if selected is not None:
                # Pen-rounded dose chosen on screen — state it as the daily dose.
                items.append(
                    f"\u2022 <b>GH dose:</b> Selected daily dose (pen-rounded): "
                    f"{self._fmt_value(selected, 3)} mg/day "
                    f"({self._fmt_value(selected * 7, 3)} mg/week)"
                )
            elif daily is not None:
                weekly = f"{self._fmt_value(daily * 7, 3)} mg/week"
                bsa = (self.results.get("bsa") or {}).get("value")
                if bsa:
                    weekly += f", {self._fmt_value(daily * 7 / bsa, 1)} mg/m\u00b2/week"
                items.append(
                    f"\u2022 <b>GH initial dose:</b> {self._fmt_value(daily, 3)} mg/day ({weekly})"
                )

        if not items:
            return

        story.append(
            Paragraph("Additional Parameters", self.styles["SectionTitle"])
        )
        for item in items:
            story.append(Paragraph(item, self.styles["BulletItem"]))
        story.append(Spacer(1, 8))

    def _add_warnings(self, story):
        """Add validation warning messages if present."""
        messages = self.results.get("validation_messages", [])
        if not messages:
            return

        story.append(Paragraph("Warnings", self.styles["SectionTitle"]))

        for msg in messages:
            # Warning symbol + message
            story.append(
                Paragraph(f"\u26a0 {msg}", self.styles["WarningText"])
            )
        story.append(Spacer(1, 8))

    def _add_chart_images(self, story):
        """Decode base64 data URL chart images and embed in PDF.

        Rejected images are recorded on ``self.rejected_images`` AND surfaced in
        the report itself (see below), so an oversized/invalid chart is never
        silently dropped without notice.
        """
        if not self.chart_images:
            return

        chart_labels = {"height": "Height", "weight": "Weight", "bmi": "BMI", "ofc": "OFC"}
        first_chart = True
        for chart_name, data_url in self.chart_images.items():
            try:
                _, image_bytes = _decode_chart_image(data_url)
            except ValueError as e:
                logger.warning("Skipping chart image %s: %s", chart_name, e)
                self.rejected_images.append({"chart": chart_name, "reason": str(e)})
                continue

            img = Image(
                BytesIO(image_bytes),
                width=15 * cm,
                height=10 * cm,
                kind="proportional",
            )
            label = chart_labels.get(chart_name, chart_name.capitalize())
            block = []
            if first_chart:
                block.append(Paragraph("Growth Charts", self.styles["SectionTitle"]))
                # Charts are the PNGs rendered in the user's browser, embedded
                # as-is. Unlike the numeric results, they are NOT regenerated
                # server-side, so flag them as client-supplied (review #7).
                block.append(Paragraph(
                    "Charts below are reproduced from the images generated in your "
                    "browser and have not been re-rendered server-side.",
                    self.styles["SubInfo"],
                ))
                block.append(Spacer(1, 4))
                first_chart = False
            block.append(Paragraph(f"<b>{label}</b>", self.styles["Normal"]))
            block.append(Spacer(1, 4))
            block.append(img)
            block.append(Spacer(1, 12))
            story.append(KeepTogether(block))

        # Surface any rejected charts in the report rather than dropping them
        # silently (review #8). This runs even when every image was rejected.
        if self.rejected_images:
            heading = "Growth Charts" if first_chart else None
            block = []
            if heading:
                block.append(Paragraph(heading, self.styles["SectionTitle"]))
            names = ", ".join(
                chart_labels.get(r["chart"], str(r["chart"]).capitalize())
                for r in self.rejected_images
            )
            block.append(Paragraph(
                f"⚠ The following charts could not be included and were "
                f"omitted: {names}.",
                self.styles["WarningText"],
            ))
            block.append(Spacer(1, 8))
            story.append(KeepTogether(block))

    def _add_previous_measurements(self, story):
        """Add previous measurements table on a new page."""
        prev = self.results.get("previous_measurements")
        if not prev or not isinstance(prev, list):
            return

        story.append(PageBreak())
        story.append(
            Paragraph("Previous Measurements", self.styles["SectionTitle"])
        )

        # Build table data
        header = ["Date", "Age (years)", "Height (cm)", "Ht Centile", "Weight (kg)", "Wt Centile"]
        data = [header]

        for entry in prev:
            date_str = self._format_date(entry.get("date", ""))
            age = entry.get("age", "")
            if isinstance(age, (int, float)):
                age = f"{age:.2f}"

            ht = entry.get("height", {})
            ht_val = self._fmt_value(ht.get("value"), 1) if isinstance(ht, dict) else ""
            ht_centile = self._fmt_centile(ht.get("centile")) if isinstance(ht, dict) else ""

            wt = entry.get("weight", {})
            wt_val = self._fmt_value(wt.get("value"), 1) if isinstance(wt, dict) else ""
            wt_centile = self._fmt_centile(wt.get("centile")) if isinstance(wt, dict) else ""

            data.append([date_str, age, ht_val, ht_centile, wt_val, wt_centile])

        col_widths = [2.8 * cm, 2.5 * cm, 2.5 * cm, 2.5 * cm, 2.5 * cm, 2.5 * cm]
        table = Table(data, colWidths=col_widths)
        table.setStyle(TableStyle(_table_style(9, 5, 6)))
        story.append(table)
        story.append(Spacer(1, 8))

    def _add_disclaimer(self, story):
        """Add disclaimer text at the end of the report."""
        story.append(Spacer(1, 12))
        story.append(Paragraph(DISCLAIMER_TEXT, self.styles["Disclaimer"]))

    # --- Helpers ---

    @staticmethod
    def _fmt_centile(val):
        """Format centile: 1dp with % suffix. e.g. 46.4%"""
        if val is None or val == "":
            return "N/A"
        return f"{float(val):.1f}%"

    @staticmethod
    def _fmt_sds(val):
        """Format SDS: 2dp with explicit sign. e.g. +0.16 or -0.39"""
        if val is None or val == "":
            return "N/A"
        v = float(val)
        return f"{v:+.2f}"

    @staticmethod
    def _fmt_value(val, dp=1):
        """Format a numeric value to given decimal places."""
        if val is None or val == "":
            return ""
        return f"{float(val):.{dp}f}"

    @staticmethod
    def _format_date(date_str):
        """Convert YYYY-MM-DD to DD/MM/YYYY. Returns original string on failure."""
        try:
            d = dt.strptime(date_str, "%Y-%m-%d")
            return d.strftime("%d/%m/%Y")
        except (ValueError, TypeError):
            return str(date_str)

    @staticmethod
    def _format_calendar_age(age_dict):
        """Format age_calendar dict as human-readable string."""
        if not age_dict:
            return ""
        parts = []
        years = age_dict.get("years", 0)
        months = age_dict.get("months", 0)
        days = age_dict.get("days", 0)
        if years:
            parts.append(f"{years} year{'s' if years != 1 else ''}")
        if months:
            parts.append(f"{months} month{'s' if months != 1 else ''}")
        if days or not parts:
            parts.append(f"{days} day{'s' if days != 1 else ''}")
        return ", ".join(parts)
