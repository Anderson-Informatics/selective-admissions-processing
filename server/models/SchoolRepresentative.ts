import mongoose, { Schema } from 'mongoose'

export interface SchoolRepresentative {
  userId: string
  schoolIds: string[]
  groups: string[]
  /** schoolId → groups this rep is the authoritative (primary) representative for. */
  schoolPrimaryGroups: Record<string, string[]>
  active: boolean
}
const schema = new Schema<SchoolRepresentative>({
  userId: { type: String, required: true, unique: true },
  schoolIds: { type: [String], default: [] },
  groups: { type: [String], default: [] },
  schoolPrimaryGroups: { type: Object, default: {} },
  active: { type: Boolean, default: true }
}, { timestamps: true })
export const SchoolRepresentativeModel: mongoose.Model<SchoolRepresentative> = (mongoose.models.SchoolRepresentative as mongoose.Model<SchoolRepresentative>) || mongoose.model<SchoolRepresentative>('SchoolRepresentative', schema)
