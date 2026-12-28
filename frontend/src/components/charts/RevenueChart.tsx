'use client';

import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import { Card, CardBody } from '@/components/ui';

interface RevenueData {
  month: string;
  revenue: number;
  subscriptions?: number;
}

interface RevenueChartProps {
  data: RevenueData[];
  title?: string;
  height?: number;
}

export function RevenueChart({ data, title = 'Revenue Trend', height = 300 }: RevenueChartProps) {
  return (
    <Card>
      <CardBody>
        <h3 className="mb-3 text-base font-semibold text-text">
          {title}
        </h3>
        {data && data.length > 0 ? (
          <ResponsiveContainer width="100%" height={height}>
            <LineChart data={data}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="month" />
              <YAxis />
              <Tooltip
                formatter={(value: number) => `$${value.toLocaleString()}`}
                contentStyle={{
                  backgroundColor: 'rgba(255, 255, 255, 0.95)',
                  border: '1px solid #ccc',
                  borderRadius: '4px',
                }}
              />
              <Legend />
              <Line
                type="monotone"
                dataKey="revenue"
                stroke="#8884d8"
                strokeWidth={2}
                name="Revenue"
                dot={{ fill: '#8884d8' }}
              />
              {data[0]?.subscriptions !== undefined && (
                <Line
                  type="monotone"
                  dataKey="subscriptions"
                  stroke="#82ca9d"
                  strokeWidth={2}
                  name="Subscriptions"
                  dot={{ fill: '#82ca9d' }}
                />
              )}
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <div className="flex items-center justify-center" style={{ height }}>
            <p className="text-sm text-text-muted">
              No revenue data available
            </p>
          </div>
        )}
      </CardBody>
    </Card>
  );
}
