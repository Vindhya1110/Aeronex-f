"""sensor_readings: every raw hardware line received over Wi-Fi

Revision ID: 0009
Revises: 0008
"""
from alembic import op
import sqlalchemy as sa

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "sensor_readings",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("device_id", sa.String(64), nullable=False),
        sa.Column("timestamp_utc", sa.DateTime(timezone=True), nullable=False),
        sa.Column("uptime_ms", sa.Integer(), nullable=False),
        sa.Column("mq135_raw", sa.Integer()), sa.Column("mq131_raw", sa.Integer()),
        sa.Column("dht_temperature", sa.Float()), sa.Column("humidity", sa.Float()),
        sa.Column("bmp_temperature", sa.Float()), sa.Column("pressure_hpa", sa.Float()), sa.Column("altitude_m", sa.Float()),
        sa.Column("pm1", sa.Float()), sa.Column("pm25", sa.Float()), sa.Column("pm10", sa.Float()),
        sa.Column("raw_line", sa.String(400), nullable=False),
    )
    op.create_index("ix_sensor_readings_dev_ts", "sensor_readings", ["device_id", "timestamp_utc"])


def downgrade():
    op.drop_index("ix_sensor_readings_dev_ts", "sensor_readings")
    op.drop_table("sensor_readings")
